/**
 * The versioned Agent Handoff Proof (#1645, #1648, #1653): one shareable JSON document that carries a task, the change
 * it proposed, the evidence and checks behind it, what work is left, and the filtered trace a fresh consumer replays
 * without the previous conversation.
 *
 * A proof adds no second trace format. It reads a parsed `TraceDocument`, so every reference is the safe value that
 * contract already holds: a site-relative path, a content hash, or an `https:` URL. It copies named fields only, never a
 * prompt or a chain of thought, and it withholds a reference the reader's audience may not see before either format is
 * written. Building, verifying, and replaying read no clock, network, environment, or producer state.
 *
 * `buildAgentHandoffProof`, `agentHandoffProofJson`, `verifyAgentHandoffProof`, and `replayAgentHandoffProof` live in
 * `../trace/handoff-proof.ts`; the contract types here are type-only and add no runtime export.
 */
import type { VisibilityValue } from "./permissions.ts";
import type { TraceDocument, TraceEventStatus, TraceReceipt, TraceReplayResult, TraceTask } from "./trace.ts";

/** The Agent Handoff Proof format this release writes. Only 1 exists. */
export type AgentHandoffVersion = 1;

/** The rule for one reference the trace names, read with the same visibility vocabulary as a page. */
export interface AgentHandoffAccess {
  /** The safe reference the trace names, such as `checks/upgrade.txt`. */
  readonly reference: string;
  /** `public`, `private`, or the audiences that may read the reference. */
  readonly visibility: VisibilityValue;
}

/** One verification event as the proof publishes it. */
export interface AgentHandoffCheck {
  /** The event's position in the trace. */
  readonly sequence: number;
  /** The command or capability that ran. */
  readonly capability: string;
  /** How the check ended; `skipped` is never read as a pass. */
  readonly status: TraceEventStatus;
  /** The safe reference the check produced, absent when the reader may not see it. */
  readonly result?: string;
}

/** One unfinished item the next consumer must pick up. */
export interface AgentHandoffRemaining {
  readonly sequence: number;
  readonly capability: string;
  /** `failed`, `refused`, or `skipped`; never `ok`. */
  readonly status: TraceEventStatus;
  /** Why it did not finish, copied from the trace; already redacted by the trace parser. */
  readonly reason?: string;
}

/** The public handoff: task, change, evidence, checks, remaining work, and the trace a fresh consumer replays. */
export interface AgentHandoffProof {
  readonly version: AgentHandoffVersion;
  readonly format: "mizzen-agent-handoff-proof";
  readonly task: TraceTask;
  /** The input snapshot the run was pinned to. */
  readonly snapshot: string;
  /** The status of the last event, or `null` when the trace has no event. */
  readonly state: TraceEventStatus | null;
  /** The trace id this proof was built from, before restricted references were withheld. */
  readonly sourceTrace: string;
  /** The audiences the proof was filtered for, sorted; empty for the public reader. */
  readonly audience: readonly string[];
  /** Receipts that name a change, in trace order. */
  readonly change: readonly TraceReceipt[];
  /** Every safe reference the proof carries, sorted and deduplicated. */
  readonly evidence: readonly string[];
  /** Every verification event, in trace order. */
  readonly checks: readonly AgentHandoffCheck[];
  /** Failed, refused, and skipped events, in trace order. */
  readonly remaining: readonly AgentHandoffRemaining[];
  /** How many references were withheld from this reader. */
  readonly withheld: number;
  /** The source trace with the withheld references removed, so replay needs no producer state. */
  readonly trace: TraceDocument;
  /** SHA-256 over this proof without `digest`; two builds from the same input give the same value. */
  readonly digest: string;
}

/** What a caller hands in. */
export interface AgentHandoffInput {
  /** `AGENT_HANDOFF_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** The parsed trace to project; it is parsed again so an unchecked value cannot widen the proof. */
  readonly trace: TraceDocument;
  /** Visibility per reference; a reference absent here is public. */
  readonly access?: readonly AgentHandoffAccess[];
  /** Audiences the reader holds; empty or absent means the public reader. */
  readonly audience?: readonly string[];
}

/** One reason the proof refused an input or failed verification. */
export interface AgentHandoffProblem {
  /** JSON Pointer to the offending value, such as `/access/0`; `""` is the whole value. */
  readonly path: string;
  /** Stable identifier, such as `agent-handoff.duplicate-access`. */
  readonly code: string;
  /** What is wrong and what to supply instead, in one sentence. Never quotes a withheld value. */
  readonly message: string;
}

/** The result of building: the proof only when the input passed, otherwise every problem found. */
export interface AgentHandoffResult {
  readonly proof?: AgentHandoffProof;
  readonly problems: readonly AgentHandoffProblem[];
}

/** What verification is asked to check besides the proof's own digest and shape. */
export interface AgentHandoffVerifyOptions {
  /** The snapshot the consumer expects; a different one is a failure, not a warning. */
  readonly snapshot?: string;
}

/** What verifying one untrusted proof found. */
export interface AgentHandoffVerification {
  /** True only when the digest, the trace, and every published summary entry check out. */
  readonly ok: boolean;
  /** The verified proof; present exactly when `ok` is true. */
  readonly proof?: AgentHandoffProof;
  /** The digest the value carried, or `""` when it had none. */
  readonly digest: string;
  /** The trace's snapshot, or `""` when the value carried no valid trace. */
  readonly snapshot: string;
  /** Every reason verification failed, in path then code order. */
  readonly problems: readonly AgentHandoffProblem[];
}

/** What replaying one untrusted proof found: verification first, then the recorded event order. */
export interface AgentHandoffReplay {
  readonly verification: AgentHandoffVerification;
  /** Present exactly when verification passed; a failed proof is never replayed. */
  readonly replay?: TraceReplayResult;
}
