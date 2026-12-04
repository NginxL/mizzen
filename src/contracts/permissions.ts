/**
 * The access policy contract: one versioned document that says what a task may read, write, run, reach over the
 * network, and publish, and which of those need a separate approval.
 *
 * The parser in `src/permissions/policy.ts` validates against `schema/access-policy.schema.json`, fills the
 * least-privilege defaults, and refuses a capability that names no usable grant. Every decision it produces names
 * the capability, the rule that allowed or denied it, and the approval used, so an audit line never paraphrases.
 */
import type { GatewayPolicyLock } from "./clients.ts";

/** What a task is allowed to do. Each capability is independent: one never implies another. */
export type AccessCapability = "read" | "write" | "execute" | "network" | "publish";

/** The four operations the gateway policy distinguishes. Each maps to exactly one capability. */
export type AccessOperation = "read" | "propose-edit" | "execute" | "propose-publish";

/** How much an operation can change if it is misused. */
export type AccessRisk = "low" | "medium" | "high";

/** The declared risk of one operation in one policy-table version. */
export interface AccessOperationRisk {
  readonly version: 1;
  readonly operation: AccessOperation;
  readonly risk: AccessRisk;
  /** A reserved operation needs its own capability; a lower one never covers it. */
  readonly reserved: boolean;
}

/** The stage a network destination is approved for. Build, verify, and replay are offline by default. */
export type AccessStage = "build" | "verify" | "replay" | "publish";

/** How sensitive content is, from publishable to secret. An absent classification is public. */
export type AccessClassification = "public" | "internal" | "restricted" | "secret";

/** The semantic thing a read decision is about. */
export type AccessResourceKind = "page" | "block" | "collection" | "record" | "field" | "audience" | "other";

/** One read target, named by its stable id and the page or collection it belongs to. */
export interface AccessResource {
  readonly kind: AccessResourceKind;
  readonly id: string;
  /** The page URL, source path, or id the resource belongs to, when one does. */
  readonly page?: string;
  /** The collection name for a record, field, or collection resource. */
  readonly collection?: string;
  /** The field name for a field resource. */
  readonly field?: string;
  /** Audiences that must all be allowed; absent or empty means public. */
  readonly audiences?: readonly string[];
  /** How sensitive the resource is; absent means public. */
  readonly classification?: AccessClassification;
}

/**
 * Who may read a page, a collection, or a block. `public` is everyone, `private` is nobody without an explicit
 * audience, and a list names every audience a reader must hold. An absent value inherits the next rule and finally
 * `public`.
 */
export type VisibilityValue = "public" | "private" | readonly string[];

/** The cache boundary a variant is written under. A private variant is never stored under a public key. */
export interface AccessCachePolicy {
  readonly scope: "public" | "audience" | "preview";
  /** SHA-256 of the policy digest, the variant's audience, and a preview's canonical base and commit. */
  readonly key: string;
  /** `Cache-Control` directives the host should attach to every resource of this variant. */
  readonly directives: readonly string[];
}

/** What a build tells its outputs about the audience it was restricted to. */
export interface SiteAccess {
  readonly version: 1;
  /** Audiences the build was allowed to publish; empty for the public default. */
  readonly audience: readonly string[];
  /** SHA-256 of every visibility rule that shaped the build. */
  readonly policy: string;
  readonly cache: AccessCachePolicy;
}

/** One resource a host may enforce access against, as the variant manifests it. */
export interface AccessManifestResource {
  readonly kind: "page" | "collection";
  /** The page URL or collection name. */
  readonly id: string;
  /** The page's output URL, when the resource is a page. */
  readonly url?: string;
  /** The page's source file, when the resource is a page. */
  readonly source?: string;
  /** Audiences a reader must hold; empty means public. */
  readonly audiences: readonly string[];
  /** True when the resource is readable only by the named audiences. */
  readonly private: boolean;
}

/** The versioned access manifest a host reads instead of the engine's internals. */
export interface AccessManifest {
  readonly version: 1;
  readonly policy: string;
  readonly variant: {
    readonly audience: readonly string[];
    /** The path the variant deploys under; its own base is the boundary between variants. */
    readonly route: string;
    readonly cache: AccessCachePolicy;
  };
  /** The one response a host gives for a resource the manifest does not name. */
  readonly denied: {
    readonly status: 404;
    readonly body: string;
  };
  /** Every resource this variant contains, sorted by kind then id. */
  readonly resources: readonly AccessManifestResource[];
}

/** A verified identity a host adapter hands to {@link decideHostAccess}; Mizzen never authenticates anyone. */
export interface HostIdentity {
  /** True only when the host verified the request's credential. */
  readonly authenticated: boolean;
  /** Audiences the verified identity holds. */
  readonly audiences: readonly string[];
}

/** One resource a host asks about, after it authenticated the request. */
export interface HostAccessRequest {
  readonly identity?: HostIdentity;
  readonly resource: {
    readonly kind: "page" | "collection";
    readonly id: string;
  };
}

/** The host's answer: never a confidential title, body, or page count. */
export interface HostAccessDecision {
  readonly status: 200 | 401 | 403 | 404;
  readonly allowed: boolean;
  readonly headers: Readonly<Record<string, string>>;
  /** A safe body for a denied request; absent when allowed. */
  readonly body?: string;
}

/** The read part: public pages, allowed audiences, and optional page, block, collection, and field allowlists. */
export interface AccessReadPolicy {
  /** Whether content without an audience is readable. Default `true`. */
  readonly public: boolean;
  /** Audiences the task may read; a resource with any other audience is denied. Empty means public only. */
  readonly audiences: readonly string[];
  /** Classifications the task may read. Absent means public only. */
  readonly classifications?: readonly AccessClassification[];
  /** Page allowlist: URLs, source paths, ids, or globs. Absent means every public page. */
  readonly pages?: readonly string[];
  /** Block allowlist. Absent means every block of a readable page. */
  readonly blocks?: readonly string[];
  /** Collection allowlist. Absent means no collection data; an empty list means none. */
  readonly collections?: readonly string[];
  /** Per-collection field allowlist. A collection left out publishes no field. */
  readonly fields?: Readonly<Record<string, readonly string[]>>;
}

/** The semantic half of a write grant: which pages, blocks, collections, or files the write may target. */
export interface AccessWriteScope {
  readonly pages: readonly string[];
  readonly blocks: readonly string[];
  readonly collections: readonly string[];
  readonly files: readonly string[];
}

/** The write part: an allowed path list and a semantic scope. Both must allow the target. */
export interface AccessWritePolicy {
  /** Site-relative paths or globs the task may write. */
  readonly paths: readonly string[];
  /** The pages, blocks, collections, or files the write is about. */
  readonly scope: AccessWriteScope;
}

/** One check runner the task may execute. */
export interface AccessRunnerGrant {
  readonly name: string;
  /** Input names the runner may receive. `*` allows every input the runner declares. */
  readonly inputs: readonly string[];
  /** Resources the runner may read. `*` allows the runner's declared resources, never an arbitrary one. */
  readonly resources: readonly string[];
  /** Command arguments the runner may receive. Absent or empty allows none. */
  readonly arguments?: readonly string[];
}

/** The check part: a named runner list. Running a check never grants commands or network access. */
export interface AccessCheckPolicy {
  readonly runners: readonly AccessRunnerGrant[];
}

/** The network part: explicit destinations, limited to explicit stages. Both must match. */
export interface AccessNetworkPolicy {
  readonly destinations: readonly string[];
  readonly stages: readonly AccessStage[];
}

/** Which capabilities need a separate, explicit approval. One answer never covers another capability. */
export interface AccessApprovalPolicy {
  readonly read: boolean;
  readonly write: boolean;
  readonly execute: boolean;
  readonly network: boolean;
  readonly publish: boolean;
}

/** The independent switches. A capability is denied unless its switch is true. */
export interface AccessCapabilities {
  readonly read: boolean;
  readonly write: boolean;
  readonly execute: boolean;
  readonly network: boolean;
  readonly publish: boolean;
}

/** One versioned access policy, with every default filled. */
export interface AccessPolicy {
  readonly version: 1;
  /** The task this policy belongs to, or `site` for the site default. */
  readonly task: string;
  /** The policy this one was delegated from, by fingerprint; absent for a root policy. */
  readonly delegatedFrom?: string;
  readonly capabilities: AccessCapabilities;
  readonly read: AccessReadPolicy;
  readonly write: AccessWritePolicy;
  readonly check: AccessCheckPolicy;
  readonly network: AccessNetworkPolicy;
  readonly approvals: AccessApprovalPolicy;
}

/** One located validation problem. `path` is a JSON Pointer into the parsed document. */
export interface AccessPolicyProblem {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/**
 * Who an agent is: a stable id, the client that runs it, and a reference to its credential. The credential is a
 * reference such as a key id, never the secret itself.
 */
export interface AgentIdentity {
  /** Stable agent id, the same across every session of one agent. */
  readonly agent: string;
  /** The client that runs the agent, such as `cli/1.0`. */
  readonly client: string;
  /** A credential reference, such as a key id or fingerprint; never the secret. */
  readonly credential: string;
}

/** One session an agent started. The id derives from the identity, never from the prompt. */
export interface AgentSession {
  readonly version: 1;
  readonly id: string;
  readonly identity: AgentIdentity;
  /** The prompt the session started with; two agents may share it and still be two sessions. */
  readonly prompt: string;
  /** The policy version and digest the session is pinned to, when it was started with one. */
  readonly policyLock?: GatewayPolicyLock;
}

/** The kind of identity that delegated authority to an agent. */
export type DelegatorKind = "person" | "service";

/** The identity an agent acts for, with provenance back to the grant that delegated the authority. */
export interface AgentDelegation {
  readonly kind: DelegatorKind;
  readonly id: string;
  /** The grant the delegation came from, such as a policy fingerprint or an approval id. */
  readonly grant: string;
}

/** An identity with every field trimmed, or every reason it was refused. */
export interface AgentIdentityParseResult {
  readonly identity?: AgentIdentity;
  readonly problems: readonly AccessPolicyProblem[];
}

/** A parsed policy, or every reason it was refused. */
export interface AccessPolicyParseResult {
  readonly policy?: AccessPolicy;
  readonly problems: readonly AccessPolicyProblem[];
}

/** One approval already answered for one capability. */
export interface AccessGrant {
  /** Stable request id, unique in the task. */
  readonly id: string;
  readonly capability: AccessCapability;
  readonly principal: string;
  readonly decision: "approved" | "rejected";
  readonly reason: string;
  /** The input snapshot the approval was made under. */
  readonly snapshot: string;
  /** The fingerprint of the access policy the approval was made under. */
  readonly policy: string;
  /** The network destination this approval names, for `network`. */
  readonly destination?: string;
  /** The stage this approval covers, for `network`. */
  readonly stage?: AccessStage;
  /** The files this approval covers, for `write`. */
  readonly files?: readonly string[];
  /** The check runner this approval covers, for `execute`. */
  readonly runner?: string;
  /** The agent this approval was granted to; absent covers every agent. */
  readonly actor?: string;
  /** The delegating identity this approval was granted to; absent covers every delegator. */
  readonly delegator?: string;
  /** The instant the approval stops covering work, as ISO-8601; absent never expires. */
  readonly expiresAt?: string;
  /** The instant the approval was revoked, as ISO-8601; absent means it stands. */
  readonly revokedAt?: string;
  /** The operation this approval covers; absent covers the whole capability scope. */
  readonly action?: AccessOperation;
  /** The one resource this approval covers, as the audit line names it; absent covers the request scope. */
  readonly resource?: string;
}

/** Everything one decision needs. */
export interface AccessRequest {
  readonly capability: AccessCapability;
  readonly task: string;
  readonly snapshot: string;
  /** The agent that makes the request; absent only for an unattributed build. */
  readonly actor?: AgentIdentity;
  /** The identity the agent acts for, with the grant its authority came from. */
  readonly delegator?: AgentDelegation;
  /** The explicit time the decision is made at, as ISO-8601; needed to honour expiry and revocation. */
  readonly now?: string;
  /** The operation the request is made through, when it came from `decideOperation`. */
  readonly operation?: AccessOperation;
  /** The resource for `read`. */
  readonly resource?: AccessResource;
  /** The site-relative path for `write`. */
  readonly path?: string;
  /** The semantic scope for `write`. */
  readonly scope?: AccessWriteScope;
  /** The runner name for `execute`. */
  readonly runner?: string;
  readonly inputs?: readonly string[];
  /** Runner resources, checked against the grant's own list. */
  readonly resources?: readonly string[];
  /** Command arguments, checked against the runner grant before anything starts. */
  readonly arguments?: readonly string[];
  /** The destination for `network`. */
  readonly destination?: string;
  /** The stage for `network`. */
  readonly stage?: AccessStage;
  /** Approvals the caller holds; a stale one never resumes work. */
  readonly approvals?: readonly AccessGrant[];
}

/** Why one request was allowed or denied. */
export interface AccessDecision {
  readonly allowed: boolean;
  readonly capability: AccessCapability;
  /** The rule that decided it, such as `read.audiences` or `approval.required`. */
  readonly rule: string;
  /** One sentence a person can act on; it never repeats denied content. */
  readonly reason: string;
  /** The approval id used, when one was. */
  readonly approval?: string;
}

/** A machine-readable denial: a stable code, the policy reference, the needed scope, and a safe next action. */
export interface AccessDenial {
  readonly capability: AccessCapability;
  /** The operation the request was made through, when it came from `decideOperation`. */
  readonly operation?: AccessOperation;
  /** A stable code, the same as the decision rule, such as `capability.write` or `approval.required`. */
  readonly code: string;
  /** The fingerprint of the policy that denied it, never a path. */
  readonly policy: string;
  /** The capability the caller needs, such as `write`; never a restricted resource name. */
  readonly scope: string;
  /** One sentence a person can act on, naming no denied resource, value, or secret. */
  readonly action: string;
}

/** A request that names one of the four operations instead of a raw capability. */
export interface AccessOperationRequest extends Omit<AccessRequest, "capability"> {
  readonly operation: AccessOperation;
}

/** A decision that also names the operation and its declared risk. */
export interface AccessOperationDecision extends AccessDecision {
  readonly operation: AccessOperation;
  readonly risk: AccessRisk;
}

/** The Portable Policy Decision format this build writes and reads. Additive fields keep it. */
export type PolicyDecisionFormat = 1;

/** What a replay decided for one request. */
export type PolicyDecisionOutcome = "allow" | "deny";

/** The kind of resource a portable decision names: a read resource, or the path, runner, or destination it acts on. */
export type PolicyDecisionResourceKind = AccessResourceKind | "path" | "runner" | "destination";

/** The resource an allowed decision acted on; a denied decision never carries one. */
export interface PolicyDecisionResource {
  readonly kind: PolicyDecisionResourceKind;
  readonly id: string;
}

/**
 * One portable allow/deny decision: the actor, the resource (allowed only), the policy fingerprint, the snapshot, the
 * approval reference, and the rule that decided it. A denial carries an {@link AccessDenial} and no resource, so the
 * requester never learns a source, path, page, audience, or value it may not see. Authentication belongs to the host;
 * replay only reads the identity the caller already verified.
 */
export interface PortablePolicyDecision {
  readonly version: PolicyDecisionFormat;
  readonly decision: PolicyDecisionOutcome;
  readonly capability: AccessCapability;
  /** The operation the request was made through, when it named one. */
  readonly operation?: AccessOperation;
  /** The verified agent that made the request; null for an unattributed build. */
  readonly actor: AgentIdentity | null;
  /** The identity the agent acted for, when the request named one. */
  readonly delegator?: AgentDelegation;
  /** The capability, path, runner, or destination of an allowed decision; absent for every denial. */
  readonly resource?: PolicyDecisionResource;
  /** The SHA-256 of the normalized policy the decision was made under. */
  readonly policy: string;
  readonly snapshot: string;
  /** The approval id that covered the request; null when no approval was used. */
  readonly approval: string | null;
  readonly rule: string;
  readonly reason: string;
  /** The machine-readable denial; present exactly when `decision` is `deny`. */
  readonly denial?: AccessDenial;
}

/** One request in a replay: the same shape an access decision takes, without the task and snapshot the replay fixes. */
export interface PolicyDecisionRequest extends Omit<AccessRequest, "task" | "snapshot"> {}

/** A fixed policy and snapshot, with the requests to replay against them. */
export interface PolicyDecisionInput {
  /** The version-1 access policy document; parsed before any decision. */
  readonly policy: unknown;
  /** The one snapshot every request is replayed against. */
  readonly snapshot: string;
  readonly requests: readonly PolicyDecisionRequest[];
}

/** Every decision one fixed policy and snapshot produced, sorted so replay order never changes the bytes. */
export interface PolicyDecisionReport {
  readonly version: PolicyDecisionFormat;
  /** The task named by the fixed policy. */
  readonly task: string;
  readonly snapshot: string;
  /** The SHA-256 of the normalized policy. */
  readonly policy: string;
  readonly decisions: readonly PortablePolicyDecision[];
}

/** A report, or every reason the replay was refused before it decided. */
export interface PolicyDecisionReplayResult {
  readonly report?: PolicyDecisionReport;
  readonly problems: readonly AccessPolicyProblem[];
}

/** One audit line: the task, actor, capability, decision, rule, and approval, never the content. */
export interface AccessAuditRecord {
  readonly version: 1;
  readonly task: string;
  /** The agent id that made the request; null when the request named no actor. */
  readonly actor: string | null;
  /** The client that ran the agent; null when the request named no actor. */
  readonly client: string | null;
  /** The identity the agent acted for; null when it acted for itself. */
  readonly delegator: string | null;
  readonly capability: AccessCapability;
  readonly decision: "allow" | "deny";
  readonly rule: string;
  readonly reason: string;
  readonly approval: string | null;
  readonly snapshot: string;
  readonly policy: string;
  /** A non-sensitive resource id, such as a page URL or runner name; absent when naming it would leak. */
  readonly resource?: string;
}

/** A delegated policy, or every way the child would widen the parent. */
export interface AccessDelegationResult {
  readonly policy?: AccessPolicy;
  readonly problems: readonly AccessPolicyProblem[];
}

/** One host and port an execution profile opens; a rule never opens a host without its port. */
export interface SandboxNetworkRule {
  /** A host name or IP literal, lowercase, without a scheme or port. */
  readonly host: string;
  /** The single port the rule opens. */
  readonly port: number;
}

/** The workspace-relative paths an execution may read and write; an empty list allows nothing. */
export interface SandboxFilesystemPolicy {
  /** Readable paths or globs, relative to the workspace snapshot. */
  readonly read: readonly string[];
  /** Writable paths or globs, relative to the writable overlay. */
  readonly write: readonly string[];
}

/** Network is closed unless a rule names the exact host and port. */
export interface SandboxNetworkPolicy {
  readonly allow: readonly SandboxNetworkRule[];
}

/** The ceilings one run obeys; every value is a positive integer. */
export interface SandboxLimits {
  /** CPU milliseconds the process group may consume. */
  readonly cpuMs: number;
  /** Address-space megabytes. */
  readonly memoryMb: number;
  /** Writable overlay megabytes. */
  readonly diskMb: number;
  /** Process count for the run's user. */
  readonly processes: number;
  /** Wall-clock milliseconds before the process group is killed. */
  readonly deadlineMs: number;
  /** Bytes kept from each stream, and the largest artifact. */
  readonly outputBytes: number;
}

/**
 * One versioned execution profile: what a run may read and write, which host and port it may reach, which
 * environment names it receives, and the resource ceilings it obeys. The parser in
 * `src/runtime/sandbox-profile.ts` refuses an invalid or incomplete profile before anything is created or spawned.
 */
export interface SandboxProfile {
  /** The profile contract version. Only 1 exists. */
  readonly version: 1;
  readonly filesystem: SandboxFilesystemPolicy;
  readonly network: SandboxNetworkPolicy;
  /** Environment variable names passed to the child, besides the fixed PATH, HOME, TMPDIR, LANG, and NO_COLOR. */
  readonly env: readonly string[];
  readonly limits: SandboxLimits;
}

/** A parsed profile, or every reason it was refused. */
export interface SandboxProfileValidation {
  readonly profile?: SandboxProfile;
  readonly problems: readonly AccessPolicyProblem[];
}

/** How one execution ended. Each value names exactly one outcome, so a limit is never reported as success. */
export type SandboxRunStatus =
  | "ok"
  | "failed"
  | "denied"
  | "timed-out"
  | "cancelled"
  | "output-limited"
  | "limit-reached";

/** A SHA-256 digest and the byte length it covers. */
export interface SandboxDigest {
  readonly sha256: string;
  readonly bytes: number;
}

/** One file the run wrote into its overlay, identified by a workspace-relative path. */
export interface SandboxArtifact {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** What one run cost. `durationMs` is wall-clock time and is never verified by replay. */
export interface SandboxResourceUse {
  readonly durationMs: number;
  readonly diskBytes: number;
  readonly outputBytes: number;
}

/**
 * The record one run leaves behind: the profile and snapshot digests, the command, the status, and a digest of
 * every output. An offline reader verifies it without rerunning the command.
 */
export interface SandboxReceipt {
  readonly version: 1;
  readonly profile: string;
  readonly snapshot: string;
  readonly command: readonly string[];
  readonly env: readonly string[];
  readonly status: SandboxRunStatus;
  readonly exitCode: number | null;
  readonly stdout: SandboxDigest;
  readonly stderr: SandboxDigest;
  readonly artifacts: readonly SandboxArtifact[];
  readonly resources: SandboxResourceUse;
}

/** The result of reading a receipt against observed output. */
export interface SandboxReceiptVerification {
  readonly ok: boolean;
  readonly problems: readonly AccessPolicyProblem[];
}
