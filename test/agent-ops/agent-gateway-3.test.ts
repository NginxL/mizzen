/** Local and explicitly configured transports: stdio by default, loopback HTTP on a bind, and a remote bind only with credentials. */
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentIdentity } from "../../src/contracts/permissions.ts";
import { DEFAULT_PORT, readCredentialFile, resolveTransport, startHttp } from "../../src/mcp/transport.ts";
import { copyFixture, harness } from "../mcp-helpers.ts";

const agent: AgentIdentity = { agent: "agent-a", client: "cli/1", credential: "key-a" };
const verifyCredential = (credential: string): AgentIdentity | undefined => (credential === "key-a" ? agent : undefined);

const post = (url: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

test("stdio is the default, loopback needs only a bind, and a remote bind needs a credential check", () => {
  assert.deepEqual(resolveTransport({}), { kind: "stdio" });
  assert.deepEqual(resolveTransport({ bind: "127.0.0.1" }), { kind: "loopback", host: "127.0.0.1", port: DEFAULT_PORT });
  assert.deepEqual(resolveTransport({ bind: "::1", port: 8080 }), { kind: "loopback", host: "::1", port: 8080 });
  assert.equal(resolveTransport({ bind: "0.0.0.0", verifyCredential }).kind, "remote");
  assert.throws(
    () => resolveTransport({ bind: "0.0.0.0" }),
    (error: any) => error.code === "remote-unauthenticated" && error.details.retryable === false,
  );
  assert.throws(
    () => resolveTransport({ bind: "  " }),
    (error: any) => error.code === "bad-request",
  );
});

test("a credential file maps references to agents and refuses a malformed line", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-credentials-"));
  const good = join(dir, "agents.txt");
  writeFileSync(good, "# a comment\n\nkey-a agent-a cli/1\n", "utf8");
  const verify = await readCredentialFile(good);
  assert.deepEqual(verify("key-a"), agent);
  assert.equal(verify("key-b"), undefined);

  const bad = join(dir, "bad.txt");
  writeFileSync(bad, "key-a agent-a\n", "utf8");
  await assert.rejects(readCredentialFile(bad), /must be "credential agent client"/);
});

test("a loopback endpoint answers MCP over HTTP and nothing else", async () => {
  const h = await harness(copyFixture("docs-site"));
  const transport = resolveTransport({ bind: "127.0.0.1", port: 0 });
  assert.equal(transport.kind, "loopback");
  if (transport.kind !== "loopback") return;
  const handle = await startHttp(h.server, transport);
  try {
    const initialized = await post(handle.url, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", clientInfo: { name: "http", version: "1" } },
    });
    assert.equal(initialized.status, 200);
    const init = (await initialized.json()) as any;
    assert.equal(init.result.serverInfo.name, "mizzen");

    const page = (await (await post(handle.url, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_page", arguments: { page: "/install/" } } })).json()) as any;
    assert.equal(page.result.isError, undefined);

    const notification = await post(handle.url, { jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(notification.status, 202);
    assert.equal((await fetch(handle.url)).status, 405);
    assert.equal((await (await post(handle.url, "{")).json() as any).error.message, "The body is not JSON.");
    const oversized = (await (await post(handle.url, "x".repeat(5 * 1024 * 1024))).json()) as any;
    assert.equal(oversized.error.message, "The request body is over the 4 MiB limit.");
  } finally {
    await handle.close();
    await h.close();
  }
});

test("a remote endpoint refuses a request with no credential or an unknown one", async () => {
  const h = await harness(copyFixture("docs-site"), { verifyCredential });
  const remote = resolveTransport({ bind: "0.0.0.0", verifyCredential });
  assert.equal(remote.kind, "remote");
  if (remote.kind !== "remote") return;
  // The handler decides by kind, so a loopback socket exercises the remote rule without exposing the test machine.
  const handle = await startHttp(h.server, { ...remote, host: "127.0.0.1", port: 0 });
  try {
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", _meta: { session: "remote" } } };
    assert.equal((await post(handle.url, init)).status, 401);

    const unknown = (await (await post(handle.url, init, { authorization: "Bearer key-bogus" })).json()) as any;
    assert.equal(unknown.error.data.code, "unauthenticated");

    const opened = (await (await post(handle.url, init, { authorization: "Bearer key-a" })).json()) as any;
    assert.deepEqual(opened.result.capabilities.experimental.mizzen.identity, { agent: "agent-a", client: "cli/1" });
  } finally {
    await handle.close();
    await h.close();
  }
});
