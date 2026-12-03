/**
 * The MCP server core: newline-delimited JSON-RPC 2.0 over a pair of streams (stdio in production).
 * `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, and
 * `resources/templates/list` are answered. stdout carries protocol messages only; the logger is for stderr.
 *
 * Every call belongs to a session pinned to one site snapshot, has its own stage deadline, can be cancelled at a safe
 * boundary, and answers with the same bounded, redacted failure shape. Long-running work is started through the
 * runtime, which keeps its state across a stdio reconnect.
 */
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { ClientHello, ClientProfile } from "../contracts/clients.ts";
import { GATEWAY_SESSION_VERSION } from "../contracts/version.ts";
import { detectClient } from "../clients/detect.ts";
import { policyLockOf } from "../permissions/lock.ts";
import { CLIENT_CONTRACT_VERSION } from "../clients/version.ts";
import { credentialOf, type CredentialVerifier } from "./gateway/identity.ts";
import { healthReport, type HealthReport, type HealthTransport } from "./health.ts";
import { DEFAULT_LIMITS, MAX_PACK_TOKENS, McpError, capAnswer, scrub, timeoutFor, type Limits } from "./limits.ts";
import { contractDescriptor } from "./descriptor.ts";
import type { Registry } from "./registry.ts";
import { listResources, readResource } from "./resources.ts";
import { failureOf, normalizeFailure, publicMessage, publicValue, type McpFailure, type Stage } from "./runtime/errors.ts";
import { Runtime, type Session } from "./runtime/operations.ts";
import type { SiteState, SiteView } from "./site.ts";
import type { Tool } from "./tool.ts";

export const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

/** The version of the extra contract this server announces beside the MCP protocol version. */
export const CONTRACT_VERSION = 1;

/** Every client capability this contract negotiates, in report order. */
const CAPABILITY_NAMES = ["tools", "resources", "notifications", "progress", "longRunningTasks", "approvals", "editing", "cursors"] as const;

export interface ServerInfo {
  readonly name: string;
  readonly version: string;
}

export interface ServerOptions {
  readonly site: SiteState;
  readonly registry: Registry;
  readonly info: ServerInfo;
  readonly limits?: Partial<Limits>;
  readonly log?: (message: string) => void;
  /** Resolves the credential reference a caller sends; absent trusts local callers without one. */
  readonly verifyCredential?: CredentialVerifier;
  /** The project id this server serves; a caller may name it, never another one. */
  readonly project?: string;
  /** Called once the `initialize` hello is read, before any tool runs. */
  readonly onClient?: (profile: ClientProfile) => void;
}

type Id = string | number | null;
interface Request {
  readonly jsonrpc?: string;
  readonly id?: Id;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
}
type Response = { jsonrpc: "2.0"; id: Id } & ({ result: unknown } | { error: { code: number; message: string; data?: McpFailure } });

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

export interface Server {
  /** Handles one decoded message; resolves to the response, or `undefined` for a notification. */
  handle(message: unknown): Promise<Response | undefined>;
  /** Reads messages from `input` until it ends, writing responses to `output`; resolves when all are answered. */
  serve(input: Readable, output: Writable): Promise<void>;
  /** Stops background work and releases this server's session files; safe to call twice. */
  close(): Promise<void>;
  /** The redacted health report of this server on one transport. */
  health(transport?: HealthTransport): HealthReport;
}

export function createServer(options: ServerOptions): Server {
  const limits: Limits = {
    ...DEFAULT_LIMITS,
    ...options.limits,
    // A caller that only lowers `callTimeoutMs` lowers the read deadline, never the verify deadline.
    readTimeoutMs: options.limits?.readTimeoutMs ?? options.limits?.callTimeoutMs ?? DEFAULT_LIMITS.readTimeoutMs,
  };
  const log = options.log ?? (() => {});
  const runtime = new Runtime(options.site, limits, () => options.site.privateFolders);
  let notifier: ((message: Record<string, unknown>) => void) | undefined;
  let client: { name: string; version: string } | undefined;
  let protocolVersion: string = SUPPORTED_VERSIONS[0];
  let inFlight = 0;
  const queue: Array<() => void> = [];
  let profile: ClientProfile | undefined;
  const controllers = new Map<string, AbortController>();
  const descriptor = contractDescriptor(options.registry.tools, SUPPORTED_VERSIONS);
  const servedProject = options.project ?? "default";
  const policyLock = options.site.access === undefined ? undefined : policyLockOf(options.site.access);

  /** The project a caller names under `_meta.mizzen.project`, as a string or an object's `id`. */
  function declaredProject(params: Record<string, unknown>): string | undefined {
    const meta = params._meta;
    const mizzen = typeof meta === "object" && meta !== null && !Array.isArray(meta) ? (meta as Record<string, unknown>).mizzen : undefined;
    if (typeof mizzen !== "object" || mizzen === null || Array.isArray(mizzen)) return undefined;
    const project = (mizzen as Record<string, unknown>).project;
    if (typeof project === "string") return project.trim() === "" ? undefined : project.trim();
    if (typeof project === "object" && project !== null && !Array.isArray(project)) {
      const id = (project as Record<string, unknown>).id;
      return typeof id === "string" && id.trim() !== "" ? id.trim() : undefined;
    }
    return undefined;
  }

  /** Waits for an in-flight slot, or `false` when the queue is full or the call is cancelled. */
  function admit(signal: AbortSignal): Promise<boolean> {
    if (inFlight < limits.maxInFlight) {
      inFlight += 1;
      return Promise.resolve(true);
    }
    if (queue.length >= limits.maxQueue) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const grant = (): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", cancel);
        inFlight += 1;
        resolve(true);
      };
      const cancel = (): void => {
        if (settled) return;
        settled = true;
        const index = queue.indexOf(grant);
        if (index >= 0) queue.splice(index, 1);
        resolve(false);
      };
      queue.push(grant);
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    });
  }

  /** Frees one slot and hands it to the first waiting call, if any. */
  function release(): void {
    inFlight -= 1;
    queue.shift()?.();
  }

  const fail = (id: Id, code: number, message: string, stage: Stage = "protocol"): Response => {
    const failure = failureOf(codeName(code), message, { stage, folders: options.site.privateFolders });
    return { jsonrpc: "2.0", id, error: { code, message: failure.message, data: failure } };
  };

  function codeName(code: number): string {
    if (code === PARSE_ERROR) return "parse-error";
    if (code === METHOD_NOT_FOUND) return "method-not-found";
    if (code === INVALID_PARAMS) return "invalid-params";
    if (code === INVALID_REQUEST) return "invalid-request";
    return "internal";
  }

  async function sessionOf(params: Record<string, unknown>, pin: boolean, version: string): Promise<{ session: Session; previous: string }> {
    const meta = typeof params._meta === "object" && params._meta !== null ? (params._meta as Record<string, unknown>) : undefined;
    const token =
      (typeof meta?.session === "string" && meta.session !== "" ? meta.session : undefined) ??
      (typeof params.session === "string" && params.session !== "" ? params.session : undefined) ??
      `stdio:${client?.name ?? ""}@${client?.version ?? ""}:${options.site.root}`;
    const project = declaredProject(params);
    if (project !== undefined && project !== servedProject) {
      // The refusal names only the project this server serves, so it cannot become a directory of other projects.
      throw new McpError("project-forbidden", `This gateway serves project \`${servedProject}\`; the requested project is not served here.`, {
        retryable: false,
        stage: "protocol",
      });
    }
    const credential = credentialOf(params);
    const identity = credential === undefined || options.verifyCredential === undefined ? undefined : options.verifyCredential(credential);
    if (options.verifyCredential !== undefined && identity === undefined && !(await runtime.hasSession(token))) {
      throw new McpError("unauthenticated", "This session is not open; send an accepted credential reference at `_meta.mizzen.credential`.", {
        retryable: false,
        stage: "protocol",
      });
    }
    const session = await runtime.openSession(token, options.site.snapshot, version, false, options.site.asOf, identity, policyLock);
    const previous = session.snapshot;
    if (pin && (session.snapshot !== options.site.snapshot || (options.site.asOf !== undefined && session.asOf !== options.site.asOf))) {
      await session.pin(options.site.snapshot, options.site.asOf);
    }
    return { session, previous };
  }

  function health(transport: HealthTransport = "stdio"): HealthReport {
    const agreed = profile === undefined ? [] : CAPABILITY_NAMES.filter((name) => profile!.capabilities[name]);
    return healthReport({
      transport,
      project: servedProject,
      snapshot: options.site.snapshot,
      ...(options.site.asOf === undefined ? {} : { asOf: options.site.asOf }),
      contract: {
        version: CONTRACT_VERSION,
        sessionVersion: GATEWAY_SESSION_VERSION,
        agreed,
        missing: profile?.fallbacks.map((fallback) => fallback.capability) ?? [],
      },
      queue: { running: inFlight, waiting: queue.length, maxInFlight: limits.maxInFlight, maxQueue: limits.maxQueue },
      sessions: { open: runtime.sessionCount, max: limits.maxSessions },
      authenticated: transport !== "remote" || options.verifyCredential !== undefined,
    });
  }

  function capabilities(session: Session, resources: boolean) {
    return {
      tools: { listChanged: false },
      ...(resources ? { resources: { listChanged: false, subscribe: false } } : {}),
      experimental: {
        mizzen: {
          contractVersion: CONTRACT_VERSION,
          sessionContractVersion: GATEWAY_SESSION_VERSION,
          descriptor,
          session: session.id,
          project: servedProject,
          snapshot: session.snapshot,
          ...(session.asOf === undefined ? {} : { asOf: session.asOf }),
          ...(session.identity === undefined ? {} : { identity: { agent: session.identity.agent, client: session.identity.client } }),
          tasks: {
            operations: ["pack", "verify", "replay"],
            async: true,
            progress: true,
            cancellation: true,
            recovery: true,
            idempotency: true,
            pagination: true,
            sessions: true,
          },
          limits: {
            maxAnswerBytes: limits.maxAnswerBytes,
            maxPackTokens: MAX_PACK_TOKENS,
            maxInFlight: limits.maxInFlight,
            maxQueue: limits.maxQueue,
            maxSessions: limits.maxSessions,
            maxOperations: limits.maxOperations,
            maxEventsPerOperation: limits.maxEventsPerOperation,
            callTimeoutMs: limits.callTimeoutMs,
            readTimeoutMs: limits.readTimeoutMs,
            contextTimeoutMs: limits.contextTimeoutMs,
            editTimeoutMs: limits.editTimeoutMs,
            verifyTimeoutMs: limits.verifyTimeoutMs,
          },
        },
      },
    };
  }

  function errorResult(
    message: string,
    code: string,
    options: {
      readonly stage?: Stage;
      readonly retryable?: boolean;
      readonly task?: string;
      readonly source?: string;
      readonly snapshot?: string;
      readonly asOf?: string;
      readonly extra?: Record<string, unknown>;
    } = {},
  ): unknown {
    const text = publicMessage(message, siteFolders());
    const failure = failureOf(code, text, {
      stage: options.stage ?? "read",
      ...(options.retryable === undefined ? {} : { retryable: options.retryable }),
      ...(options.task === undefined ? {} : { task: options.task }),
      ...(options.source === undefined ? {} : { source: options.source }),
      folders: siteFolders(),
      ...(options.extra === undefined ? {} : { extra: options.extra }),
    });
    return {
      content: [{ type: "text", text }],
      isError: true,
      structuredContent: failure,
      ...(options.snapshot === undefined
        ? {}
        : { _meta: { snapshot: options.snapshot, ...(options.asOf === undefined ? {} : { asOf: options.asOf }) } }),
    };
  }

  function siteFolders(): readonly string[] {
    return options.site.privateFolders;
  }

  async function callTool(params: Record<string, unknown>, signal: AbortSignal, controller: AbortController): Promise<unknown> {
    const name = params.name;
    if (typeof name !== "string") throw new McpError("invalid-params", "tools/call needs a tool name.", { stage: "protocol" });
    const tool = options.registry.get(name);
    if (tool === undefined) return errorResult(`Unknown tool: ${name}`, "unknown-tool", { stage: toolStage(tool) });
    if (name === "apply_edit" && profile?.capabilities.editing === false) {
      return errorResult(
        "This client declared that it cannot apply an edit safely; call propose_edit and hand the patch to a person.",
        "client-editing-unavailable",
        { stage: "edit" },
      );
    }
    const input = params.arguments ?? {};
    const problems = options.registry.validate(name, input);
    if (problems.length > 0) return errorResult(`Invalid input for ${name}: ${problems.join("; ")}`, "invalid-input", { stage: toolStage(tool) });
    const admitted = await admit(signal);
    if (!admitted) {
      if (signal.aborted) {
        return errorResult("The call was cancelled while waiting for a free slot; no result was kept.", "cancelled", {
          stage: toolStage(tool),
          retryable: true,
        });
      }
      return errorResult(
        `Too many calls are running (limit ${limits.maxInFlight}) and the queue is full (limit ${limits.maxQueue}); retry.`,
        "overload",
        { retryable: true, stage: toolStage(tool) },
      );
    }

    try {
      return await runTool(tool, name, input, params, signal, controller);
    } finally {
      release();
    }
  }

  /** The build the calling session reads: its pinned one while it is kept, otherwise the live one. */
  async function viewFor(params: Record<string, unknown>): Promise<SiteView> {
    await options.site.refresh();
    const { session } = await sessionOf(params, false, protocolVersion);
    return options.site.viewOf(session.snapshot) ?? options.site;
  }

  async function runTool(
    tool: Tool,
    name: string,
    input: unknown,
    params: Record<string, unknown>,
    signal: AbortSignal,
    controller: AbortController,
  ): Promise<unknown> {
    const { session } = await sessionOf(params, false, protocolVersion);
    const stage = toolStage(tool);
    let site: SiteView = options.site;
    if (tool.snapshotFree !== true) {
      await options.site.refresh();
      const kept = options.site.viewOf(session.snapshot);
      // An edit is refused rather than applied to source the session never saw, and nothing is written through a
      // retained copy; when the pinned build was evicted, the client must resume on the live one.
      if (kept === undefined || (kept !== options.site && tool.stage === "edit")) {
        return errorResult(
          `The site changed since this session pinned snapshot ${session.snapshot}; resume on snapshot ${options.site.snapshot} and repeat the call.`,
          "snapshot-changed",
          {
            stage,
            retryable: true,
            snapshot: options.site.snapshot,
            ...(session.asOf === undefined ? {} : { asOf: session.asOf }),
            extra: { snapshot: options.site.snapshot, previousSnapshot: session.snapshot },
          },
        );
      }
      site = kept;
    }

    const timeoutMs = timeoutFor(limits, tool.stage, tool.timeoutMs);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref();
    const meta = typeof params._meta === "object" && params._meta !== null ? (params._meta as Record<string, unknown>) : undefined;
    const progressToken = typeof meta?.progressToken === "string" || typeof meta?.progressToken === "number" ? meta.progressToken : undefined;
    const run = tool.handler(input as Record<string, unknown>, {
      site,
      signal,
      runtime,
      session,
      ...(profile === undefined ? {} : { client: profile }),
      ...(progressToken === undefined ? {} : { progressToken }),
    });
    run.catch(() => undefined); // a handler that outlives a cancel or timeout must not become an unhandled rejection
    let cancelled: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      cancelled = () => reject(new McpError("cancelled", "The call was cancelled at a safe boundary.", { stage, retryable: true }));
      if (signal.aborted) cancelled();
      else signal.addEventListener("abort", cancelled, { once: true });
    });
    try {
      const result = await Promise.race([run, aborted]);
      if (!result.isError && tool.stage === "edit" && session.snapshot !== options.site.snapshot) session.adopt(options.site.snapshot);
      return answer(result, session, stage);
    } catch (error) {
      if (timedOut) {
        return errorResult(`${name} took longer than ${timeoutMs} ms and was stopped.`, "timeout", {
          stage,
          retryable: true,
          snapshot: session.snapshot,
          ...(session.asOf === undefined ? {} : { asOf: session.asOf }),
        });
      }
      if (signal.aborted || (error instanceof McpError && error.code === "cancelled")) {
        return errorResult("The call was cancelled at a safe boundary; no result was kept.", "cancelled", {
          stage,
          retryable: true,
          snapshot: session.snapshot,
          ...(session.asOf === undefined ? {} : { asOf: session.asOf }),
        });
      }
      if (error instanceof McpError) {
        return failureResult(error, stage, session.snapshot, session.asOf);
      }
      log(`tool ${name} failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      return errorResult(`${name} failed: ${error instanceof Error ? error.message : String(error)}`, "internal", {
        stage,
        snapshot: session.snapshot,
        ...(session.asOf === undefined ? {} : { asOf: session.asOf }),
      });
    } finally {
      clearTimeout(timer);
      if (cancelled !== undefined) signal.removeEventListener("abort", cancelled);
    }
  }

  function answer(
    result: { readonly text: string; readonly data?: Record<string, unknown>; readonly isError?: boolean },
    session: Session,
    stage: Stage,
  ): unknown {
    const folders = siteFolders();
    const capped = capAnswer(scrub(result.text, folders), limits.maxAnswerBytes);
    const data = result.data === undefined ? undefined : (publicValue(result.data, folders) as Record<string, unknown>);
    const failure = result.isError === true ? normalizeFailure(data, capped.text, { stage, folders }) : undefined;
    const structured = failure ?? data;
    return {
      content: [{ type: "text", text: capped.text }],
      ...(structured === undefined || capped.truncated || !session.modern ? {} : { structuredContent: structured }),
      ...(result.isError === true ? { isError: true } : {}),
      _meta: {
        snapshot: session.snapshot,
        ...(session.asOf === undefined ? {} : { asOf: session.asOf }),
        ...(session.identity === undefined ? {} : { actor: session.identity.agent, client: session.identity.client }),
        ...(capped.truncated ? { truncated: true, limit: limits.maxAnswerBytes } : {}),
      },
    };
  }

  function failureResult(error: McpError, stage: Stage, snapshot: string, sessionAsOf?: string): unknown {
    const failure = failureOf(error.code, error.message, {
      stage: error.details.stage ?? stage,
      ...(error.details.retryable === undefined ? {} : { retryable: error.details.retryable }),
      ...(error.details.task === undefined ? {} : { task: error.details.task }),
      ...(error.details.source === undefined ? {} : { source: error.details.source }),
      folders: siteFolders(),
      ...(error.details.data === undefined ? {} : { extra: error.details.data }),
    });
    return {
      content: [{ type: "text", text: failure.message }],
      isError: true,
      structuredContent: failure,
      _meta: { snapshot, ...(sessionAsOf === undefined ? {} : { asOf: sessionAsOf }) },
    };
  }

  function toolStage(tool: Tool | undefined): Stage {
    return tool?.stage ?? "read";
  }

  /**
   * Refuses a hello this build cannot serve before any session or tool state changes: an unreadable or newer client
   * contract, or a gateway session contract this build does not speak. Every other mismatch is a reported fallback.
   */
  function negotiate(params: Record<string, unknown>, detected: ClientProfile): void {
    const problems = detected.problems.filter(
      (problem) => problem.code === "client.version-newer" || problem.code === "client.version-invalid",
    );
    if (problems.length > 0) {
      throw new McpError("contract-unsupported", problems.map((problem) => problem.message).join(" "), {
        retryable: false,
        stage: "protocol",
        data: { supported: CLIENT_CONTRACT_VERSION, problems },
      });
    }
    const meta = params._meta;
    const mizzen = typeof meta === "object" && meta !== null && !Array.isArray(meta) ? (meta as Record<string, unknown>).mizzen : undefined;
    const asked =
      typeof mizzen === "object" && mizzen !== null && !Array.isArray(mizzen)
        ? (mizzen as Record<string, unknown>).sessionContractVersion
        : undefined;
    if (asked !== undefined && asked !== GATEWAY_SESSION_VERSION) {
      throw new McpError(
        "contract-unsupported",
        `Session contract version ${JSON.stringify(asked)} is not the ${GATEWAY_SESSION_VERSION} this server writes; send ${GATEWAY_SESSION_VERSION} or update the server.`,
        { retryable: false, stage: "protocol", data: { supported: GATEWAY_SESSION_VERSION, received: asked } },
      );
    }
  }

  async function dispatch(method: string, params: Record<string, unknown>, signal: AbortSignal, controller: AbortController): Promise<unknown> {
    switch (method) {
      case "initialize": {
        if (typeof params !== "object" || params === null || Array.isArray(params)) {
          throw new McpError("invalid-params", "initialize needs a JSON object of parameters.", { stage: "protocol" });
        }
        profile = detectClient(params as unknown as ClientHello, { protocolVersions: SUPPORTED_VERSIONS });
        const upgrade = profile.problems.find((problem) => problem.code === "client.protocol-version-unsupported");
        if (upgrade !== undefined) throw new McpError(upgrade.code, upgrade.message, { stage: "protocol" });
        options.onClient?.(profile);
        negotiate(params, profile);
        const version = profile.protocolVersion;
        protocolVersion = version;
        if (typeof params.clientInfo === "object" && params.clientInfo !== null) {
          const info = params.clientInfo as Record<string, unknown>;
          client = {
            name: typeof info.name === "string" ? info.name : "",
            version: typeof info.version === "string" ? info.version : "",
          };
        }
        await options.site.refresh();
        const { session, previous } = await sessionOf(params, true, version);
        session.modern = version >= "2025-06-18";
        return {
          protocolVersion: version,
          capabilities: capabilities(session, profile.capabilities.resources),
          serverInfo: options.info,
          ...(previous === session.snapshot ? {} : { snapshotChanged: true, previousSnapshot: previous }),
          _meta: { mizzen: profile },
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: options.registry.tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
        };
      case "tools/call":
        return callTool(params, signal, controller);
      case "resources/list": {
        const view = await viewFor(params);
        return listResources(view, typeof params.cursor === "string" ? params.cursor : undefined);
      }
      case "resources/templates/list":
        return { resourceTemplates: [] };
      case "resources/read": {
        if (typeof params.uri !== "string") throw new McpError("invalid-params", "resources/read needs a uri.", { stage: "read" });
        const view = await viewFor(params);
        return { contents: [await readResource(view, params.uri)] };
      }
      default:
        throw new McpError("method-not-found", `Method not found: ${method}`, { stage: "protocol" });
    }
  }

  async function handle(message: unknown): Promise<Response | undefined> {
    if (typeof message !== "object" || message === null || Array.isArray(message)) {
      return fail(null, INVALID_REQUEST, "A message must be a JSON object.");
    }
    const request = message as Request;
    const isNotification = request.id === undefined;
    const id: Id = request.id ?? null;
    if (request.method === "notifications/cancelled") {
      const cancelledId = request.params?.requestId;
      if (typeof cancelledId === "string" || typeof cancelledId === "number") controllers.get(String(cancelledId))?.abort();
      return undefined;
    }
    if (typeof request.method !== "string") {
      // A response from the client (to a request we never send) is ignored.
      return isNotification || "result" in request || "error" in request ? undefined : fail(id, INVALID_REQUEST, "A request needs a method.");
    }
    if (isNotification) return undefined;
    const controller = new AbortController();
    const key = String(id);
    controllers.set(key, controller);
    try {
      return { jsonrpc: "2.0", id, result: await dispatch(request.method, request.params ?? {}, controller.signal, controller) };
    } catch (err) {
      if (err instanceof McpError) {
        const code = err.code === "method-not-found" ? METHOD_NOT_FOUND : err.code === "invalid-params" ? INVALID_PARAMS : INVALID_PARAMS;
        const failure = failureOf(err.code, err.message, {
          stage: err.details.stage ?? "protocol",
          ...(err.details.retryable === undefined ? {} : { retryable: err.details.retryable }),
          ...(err.details.task === undefined ? {} : { task: err.details.task }),
          ...(err.details.source === undefined ? {} : { source: err.details.source }),
          folders: siteFolders(),
          ...(err.details.data === undefined ? {} : { extra: err.details.data }),
        });
        return { jsonrpc: "2.0", id, error: { code, message: failure.message, data: failure } };
      }
      log(`${request.method} failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      return fail(id, -32603, `Internal error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      controllers.delete(key);
      controller.abort();
    }
  }

  async function serve(input: Readable, output: Writable): Promise<void> {
    const pending = new Set<Promise<void>>();
    const send = (message: unknown): void => {
      output.write(`${JSON.stringify(message)}\n`);
    };
    notifier = (message) => send(message);
    runtime.notify = notifier;
    const lines = createInterface({ input, crlfDelay: Infinity });
    for await (const line of lines) {
      if (line.trim() === "") continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        send(fail(null, PARSE_ERROR, "The message is not valid JSON."));
        continue;
      }
      const task = handle(message).then((response) => {
        if (response !== undefined) send(response);
      });
      pending.add(task);
      void task.finally(() => pending.delete(task));
    }
    await Promise.all(pending);
    await runtime.close();
    notifier = undefined;
    runtime.notify = undefined;
  }

  return {
    handle,
    serve,
    close: () => runtime.close(),
    health,
  };
}
