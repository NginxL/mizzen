/**
 * How the MCP server is reachable. stdio is the default, and HTTP is a choice only when a bind address is asked for:
 * a loopback address stays local, and a remote one is refused unless the server can verify a credential.
 */
import { createServer as createHttpServer, type IncomingMessage, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { parseAgentIdentity } from "../permissions/identity.ts";
import type { CredentialVerifier } from "./gateway/identity.ts";
import { McpError } from "./limits.ts";
import type { Server as McpServer } from "./server.ts";

/** Where the server listens. `remote` means a non-loopback address, which must authenticate every caller. */
export type Transport =
  | { readonly kind: "stdio" }
  | { readonly kind: "loopback"; readonly host: string; readonly port: number }
  | { readonly kind: "remote"; readonly host: string; readonly port: number };

export interface TransportOptions {
  /** The explicit bind address; absent keeps stdio. */
  readonly bind?: string;
  /** The HTTP port; 0 asks the system for a free one. */
  readonly port?: number;
  /** The credential check a remote bind requires. */
  readonly verifyCredential?: CredentialVerifier;
}

/** The HTTP port used when a bind address is given without one. */
export const DEFAULT_PORT = 7331;

/** Most bytes one HTTP request may carry. */
const MAX_BODY = 4 * 1024 * 1024;

const LOCAL_HOSTS = new Set(["127.0.0.1", "::1", "localhost", "[::1]"]);

/** Whether an address only reaches this machine. */
export function isLoopback(host: string): boolean {
  return LOCAL_HOSTS.has(host.trim().toLowerCase());
}

/** Throws a clear refusal when a bind address would expose the server without a credential check. */
export function resolveTransport(options: TransportOptions): Transport {
  if (options.bind === undefined) return { kind: "stdio" };
  const host = options.bind.trim();
  if (host === "") {
    throw new McpError("bad-request", "The bind address is empty; pass a host or leave the bind off for stdio.", {
      retryable: false,
      stage: "protocol",
    });
  }
  const port = options.port ?? DEFAULT_PORT;
  if (isLoopback(host)) return { kind: "loopback", host, port };
  if (options.verifyCredential === undefined) {
    throw new McpError(
      "remote-unauthenticated",
      `Refusing to bind ${host}: a remote HTTP address needs an explicit credential check, so only a local loopback bind works without one.`,
      { retryable: false, stage: "protocol" },
    );
  }
  return { kind: "remote", host, port };
}

/** A listening HTTP transport; closing it waits for the socket to be released. */export interface HttpHandle {
  readonly url: string;
  close(): Promise<void>;
}

/** A file of `credential agent client` lines, turned into a verifier; comments and blank lines are ignored. */
export async function readCredentialFile(path: string): Promise<CredentialVerifier> {
  const text = await readFile(path, "utf8");
  const byCredential = new Map<string, { agent: string; client: string; credential: string }>();
  for (const [index, line] of text.split("\n").entries()) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const [credential, agent, client, ...rest] = trimmed.split(/\s+/);
    const parsed = parseAgentIdentity({ credential, agent, client });
    if (rest.length > 0 || parsed.identity === undefined) {
      throw new McpError("bad-request", `${path}:${index + 1} must be "credential agent client".`, {
        retryable: false,
        stage: "protocol",
      });
    }
    byCredential.set(parsed.identity.credential, parsed.identity);
  }
  return (credential) => byCredential.get(credential);
}

/** The bearer credential a request carries, or `undefined`. */function credentialOf(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization;
  if (typeof header !== "string" || !header.toLowerCase().startsWith("bearer ")) return undefined;
  const value = header.slice(7).trim();
  return value === "" ? undefined : value;
}

/** The request message with its bearer credential written where the server reads one. */
function withCredential(message: unknown, credential: string | undefined): unknown {
  if (credential === undefined || typeof message !== "object" || message === null || Array.isArray(message)) return message;
  const request = message as Record<string, unknown>;
  const params = typeof request.params === "object" && request.params !== null && !Array.isArray(request.params) ? (request.params as Record<string, unknown>) : {};
  const meta = typeof params._meta === "object" && params._meta !== null && !Array.isArray(params._meta) ? (params._meta as Record<string, unknown>) : {};
  const mizzen = typeof meta.mizzen === "object" && meta.mizzen !== null && !Array.isArray(meta.mizzen) ? (meta.mizzen as Record<string, unknown>) : {};
  return { ...request, params: { ...params, _meta: { ...meta, mizzen: { ...mizzen, credential } } } };
}

/** A request body, or why it was not read. No exception text ever reaches a reply. */
type BodyRead = { readonly text: string } | { readonly reason: "too-large" | "unreadable" };

function body(request: IncomingMessage): Promise<BodyRead> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    request.on("data", (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        // Keep draining so the refusal reaches the caller instead of closing the socket under it.
        failed = true;
        resolve({ reason: "too-large" });
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (failed) return;
      resolve({ text: Buffer.concat(chunks).toString("utf8") });
    });
    request.on("error", () => resolve({ reason: failed ? "too-large" : "unreadable" }));
  });
}

function reply(response: import("node:http").ServerResponse, status: number, value: unknown): void {
  const text = value === undefined ? "" : JSON.stringify(value);
  response.writeHead(status, value === undefined ? {} : { "content-type": "application/json" });
  response.end(text);
}

/**
 * Serves one MCP server over HTTP. A remote transport answers 401 to a request without a bearer credential, and the
 * server's own verifier decides whether the credential names an agent.
 */
export async function startHttp(server: McpServer, transport: Transport & { kind: "loopback" | "remote" }): Promise<HttpHandle> {
  const http = createHttpServer((request, response) => {
    void (async () => {
      if (request.method !== "POST") {
        reply(response, 405, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "MCP over HTTP accepts POST only." } });
        return;
      }
      const credential = credentialOf(request);
      if (transport.kind === "remote" && credential === undefined) {
        reply(response, 401, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "This remote endpoint needs a bearer credential." },
        });
        return;
      }
      const read = await body(request);
      if ("reason" in read) {
        reply(response, 400, {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message: read.reason === "too-large" ? "The request body is over the 4 MiB limit." : "The request body could not be read.",
          },
        });
        return;
      }
      let message: unknown;
      try {
        message = JSON.parse(read.text);
      } catch {
        reply(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body is not JSON." } });
        return;
      }
      try {
        const answer = await server.handle(withCredential(message, credential));
        reply(response, answer === undefined ? 202 : 200, answer);
      } catch {
        // The failure itself stays server-side: a caller learns the request failed, not where in the server it broke.
        reply(response, 500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: "The server could not answer the request." } });
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(transport.port, transport.host, () => {
      http.off("error", reject);
      resolve();
    });
  });
  const address = http.address() as AddressInfo;
  return {
    url: `http://${transport.host}:${address.port}/mcp`,
    close: () => new Promise<void>((resolve) => http.close(() => resolve())),
  };
}
