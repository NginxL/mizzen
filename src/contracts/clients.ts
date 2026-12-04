/**
 * The client adapter contract: what one AI client can do, how it reaches the server, and how its
 * configuration is written. An adapter describes a client through public MCP capabilities and this
 * versioned descriptor only, so shared behavior never depends on a client's internals.
 *
 * Capabilities are conservative. A client that declares nothing gets the protocol defaults and an
 * honest fallback report; an unknown contract version is refused instead of guessed.
 */

/** The contract version this build writes and reads. */
export type ClientContractVersion = 1;

/** How a client reaches the server. Stdio is the only transport today. */
export type ClientTransport = "stdio";

/** Which optional behaviors a client supports. Every flag is independent. */
export interface ClientCapabilities {
  /** The client can call tools. */
  readonly tools: boolean;
  /** The client can read MCP resources. */
  readonly resources: boolean;
  /** The client accepts server notifications. */
  readonly notifications: boolean;
  /** The client accepts progress notifications for a long call. */
  readonly progress: boolean;
  /** The client can create and poll a long-running task instead of waiting. */
  readonly longRunningTasks: boolean;
  /** The client can ask a person to approve an action. */
  readonly approvals: boolean;
  /** The client can apply an edit safely; `false` asks for a proposed patch only. */
  readonly editing: boolean;
  /** The client can continue a list with an opaque cursor. */
  readonly cursors: boolean;
  /** The client can read a streamed answer; `false` waits for the whole answer. */
  readonly streaming: boolean;
  /** The client can work across repositories; `false` names one served site per task. */
  readonly crossRepository: boolean;
}

/** Where a client keeps its MCP server list. */
export interface ClientConfigShape {
  /** The file format the printed configuration uses. */
  readonly format: "mcp-json";
  /** The top-level key, such as `mcpServers` or `servers`. */
  readonly key: string;
  /** The server entry's name, such as `mizzen`. */
  readonly name: string;
}

/** One versioned client descriptor. */
export interface ClientDescriptor {
  /** The descriptor version; older versions remain readable through the migration path. */
  readonly contractVersion: ClientContractVersion;
  /** Stable lowercase id, such as `claude-code` or `generic`. */
  readonly id: string;
  /** The client's name, for a report. */
  readonly name: string;
  /** How the client starts the server. */
  readonly transport: ClientTransport;
  /** MCP protocol versions the adapter knows, newest first. */
  readonly protocolVersions: readonly string[];
  /** What the client can do; absent means the protocol default. */
  readonly capabilities: ClientCapabilities;
  /** Where the generated configuration goes. */
  readonly config: ClientConfigShape;
}

/** One located problem with a descriptor or a client hello. */
export interface ClientProblem {
  /** JSON Pointer to the offending value, such as `/capabilities/editing`; `""` is the document. */
  readonly path: string;
  /** Stable identifier, such as `client.capability-unknown`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
}

/** The result of validating a descriptor. */
export interface ClientValidation {
  /** The descriptor; present exactly when `problems` is empty. */
  readonly descriptor?: ClientDescriptor;
  /** Every problem, in document order. */
  readonly problems: readonly ClientProblem[];
}

/** One public tool in the installed contract. */
export interface ClientToolContract {
  /** Stable tool name, as `tools/list` publishes and `tools/call` takes. */
  readonly name: string;
  /** Capability flags a client must declare before it calls this tool; `tools` is always first. */
  readonly requires: readonly (keyof ClientCapabilities)[];
  /** The JSON Schema `tools/call` checks the arguments against; the same object `tools/list` returns. */
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

/** One answer format a tool may return. */
export interface ClientReceiptFormat {
  /** Stable id, such as `text` or `json`. */
  readonly name: "text" | "json";
  /** The media type the answer carries. */
  readonly mediaType: "text/plain" | "application/json";
  /** The MCP result field that carries the answer. */
  readonly field: string;
  /** When a client sees it and what it reads there, in one sentence. */
  readonly use: string;
}

/** What the installed server does when a capability is unavailable. */
export interface ClientFallbackPath {
  /** The capability flag this path replaces. */
  readonly capability: keyof ClientCapabilities;
  /** What the server or client does instead, in one sentence. */
  readonly fallback: string;
}

/** The installed contract a client inspects before it calls a tool. */
export interface ClientContractDescriptor {
  /** The contract version; the same number the `initialize` answer carries. */
  readonly contractVersion: ClientContractVersion;
  /** Transports the server offers, in preference order. */
  readonly transports: readonly ClientTransport[];
  /** MCP protocol versions the server answers, newest first. */
  readonly protocolVersions: readonly string[];
  /** Every public tool, in name order. */
  readonly tools: readonly ClientToolContract[];
  /** Every answer format a tool may return, in fixed order. */
  readonly receipts: readonly ClientReceiptFormat[];
  /** Every capability and its fallback, in report order. */
  readonly fallbacks: readonly ClientFallbackPath[];
}

/** One explicit degradation, with the reason the capability is unavailable. */
export interface ClientFallback {
  /** The missing capability, hyphenated, such as `long-running-tasks`. */
  readonly capability: string;
  /** What the server or client does instead. */
  readonly fallback: string;
  /** Why the capability is unavailable, in one sentence. */
  readonly reason: string;
}

/** The negotiated view of one client, built from its `initialize` hello before any tool runs. */
export interface ClientProfile {
  /** The descriptor contract version used for this profile. */
  readonly contractVersion: ClientContractVersion;
  /** The adapter id and name. */
  readonly client: { readonly id: string; readonly name: string };
  /** The MCP protocol version the server answers with. */
  readonly protocolVersion: string;
  /** The effective capabilities, after the hello and the adapter defaults. */
  readonly capabilities: ClientCapabilities;
  /** Every unavailable capability and its fallback, in a fixed order. */
  readonly fallbacks: readonly ClientFallback[];
  /** Why the hello was partly ignored; empty when it was fully understood. */
  readonly problems: readonly ClientProblem[];
  /** True when the hello carried no contract version and the version 1 defaults were applied. */
  readonly migrated: boolean;
}

/** One capability's status in a preflight result; `unavailable` is never read as a pass. */
export interface ClientCapabilityStatus {
  /** The capability flag, in contract order. */
  readonly capability: keyof ClientCapabilities;
  /** `available` only when the client declared it; every other value is `unavailable`. */
  readonly status: "available" | "unavailable";
  /** What the server or client does instead; present when the contract declares a fallback. */
  readonly fallback?: string;
  /** Why the capability is unavailable, when a fallback report names a reason. */
  readonly reason?: string;
}

/**
 * The preflight result for one client, resolved before any tool runs: a compatible path with every
 * unavailable capability named, or a versioned refusal with located problems. A missing capability is
 * `unavailable` and never counts as a pass.
 */
export interface ClientNegotiation {
  /** The client contract version this result is written with. */
  readonly format: ClientContractVersion;
  /** `ready` when every tool has a path; `refused` when no call may run. */
  readonly status: "ready" | "refused";
  /** The adapter id and name, as the client profile resolves them. */
  readonly client: { readonly id: string; readonly name: string };
  /** The MCP protocol version the server answers with. */
  readonly protocolVersion: string;
  /** Every capability, in contract order; an absent capability is never omitted. */
  readonly capabilities: readonly ClientCapabilityStatus[];
  /** Every unavailable capability and its fallback, in report order. */
  readonly fallbacks: readonly ClientFallback[];
  /** Every located problem, version errors first, in document order. */
  readonly problems: readonly ClientProblem[];
  /** True when the hello carried no contract version and the version 1 defaults were applied. */
  readonly migrated: boolean;
}

/** What a client says when it starts: the fields of an MCP `initialize` request this contract reads. */
export interface ClientHello {
  readonly protocolVersion?: string;
  readonly clientInfo?: { readonly name?: string; readonly version?: string };
  readonly capabilities?: {
    readonly roots?: unknown;
    readonly sampling?: unknown;
    readonly elicitation?: unknown;
    readonly experimental?: Readonly<Record<string, unknown>>;
    readonly tasks?: { readonly requests?: { readonly tools?: { readonly call?: unknown } } };
  };
  readonly _meta?: Readonly<Record<string, unknown>>;
}

/** The gateway session contract version this build writes and reads. */
export type GatewaySessionVersion = 1;

/** The authenticated agent a session is opened for; the identity is bound when the session opens. */
export interface GatewayAgent {
  /** Stable agent id, distinct from any display name. */
  readonly id: string;
  /** The agent's display name, for a report. */
  readonly name: string;
}

/** The client that opened a session. */
export interface GatewayClient {
  /** Stable client id, such as `claude-code`. */
  readonly id: string;
  /** The client's display name. */
  readonly name: string;
}

/** The one project a session may read. */
export interface GatewayProject {
  /** Stable project id, unique when more than one project is served. */
  readonly id: string;
  /** The site root this project was opened from. */
  readonly root: string;
}

/** The build snapshot a session is pinned to. */
export interface GatewaySnapshot {
  /** The build hash every read, search, edit proposal, and verification of the session uses. */
  readonly hash: string;
  /** The moment the snapshot stands for, as an ISO-8601 date or instant. */
  readonly asOf: string;
}

/** The policy version and hash a session is locked to; a reconnect must present the same lock. */
export interface GatewayPolicyLock {
  /** The policy version, a positive integer. */
  readonly version: number;
  /** SHA-256 of the policy the version names. */
  readonly hash: string;
}

/**
 * One versioned gateway session: who acts, for which client and project, over which pinned snapshot and policy,
 * with the capability names agreed before any tool ran. The same value is the public input a caller writes and the
 * output the server stores; parsing it never guesses a missing or newer field into a different meaning.
 */
export interface GatewaySession {
  /** The session contract version. Only 1 exists. */
  readonly contractVersion: GatewaySessionVersion;
  readonly agent: GatewayAgent;
  readonly client: GatewayClient;
  readonly project: GatewayProject;
  readonly snapshot: GatewaySnapshot;
  /** Capability names agreed by both sides, unique and in the order they were negotiated. */
  readonly capabilities: readonly string[];
  readonly policyLock: GatewayPolicyLock;
}

/** One located problem with a gateway session. */
export interface GatewaySessionProblem {
  /** JSON Pointer to the offending value, such as `/snapshot/asOf`; `""` is the document. */
  readonly path: string;
  /** Stable identifier, such as `gateway.version-newer`; never reused for another meaning. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
}

/** The result of parsing a gateway session. */
export interface GatewaySessionValidation {
  /** The session; present exactly when `problems` is empty. */
  readonly session?: GatewaySession;
  /** Every problem, in document order. */
  readonly problems: readonly GatewaySessionProblem[];
}

/** A skill package's manifest, as installed by a client. */
export interface SkillPackageManifest {
  /** The manifest schema; only `velella.skill.v1` is read. */
  readonly schemaVersion: "velella.skill.v1";
  /** The skill's stable name. */
  readonly name: string;
  /** The skill's version, an integer that only moves forward. */
  readonly version: number;
  /** The descriptor contract versions the skill teaches. */
  readonly contractVersions: readonly number[];
  /** The instruction file, relative to the package folder. */
  readonly entry: string;
  /** Every shipped file, relative with forward slashes, in a fixed order. */
  readonly files: readonly string[];
  /** The SHA-256 over each file name, a NUL, and its bytes, in manifest order. */
  readonly checksum: { readonly algorithm: "sha256"; readonly value: string };
}
