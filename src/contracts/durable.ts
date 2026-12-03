/**
 * The versioned state of one durable task: its goal, next step, input snapshot, policy, last
 * checkpoint, receipt, lease, cancellation, and recorded effects.
 *
 * A durable state is the document a fresh process reads after a crash. It names only hashes and
 * explicit values: no clock, path, or random value is read into it. `parseDurableTaskState` in
 * `../tasks/durable.ts` refuses an incomplete or tampered document, so an unfinished run is never
 * resumed from a state that cannot prove what it already applied.
 */
import type { TaskProblem } from "./task.ts";

/** The only durable task state version. */
export type DurableTaskVersion = 1;

/** The lifecycle of a durable task. `done`, `cancelled`, and `failed` are terminal. */
export type DurableTaskStatus = "ready" | "running" | "done" | "cancelled" | "failed";

/** One step that already succeeded, with the digest of the output it produced. */
export interface DurableStepRecord {
  /** The stable step id supplied by the task plan. */
  readonly id: string;
  /** Its zero-based position in the applied list. */
  readonly index: number;
  /** SHA-256 of the task id, index, and step id; stable across retries. */
  readonly idempotencyKey: string;
  /** SHA-256 of the step's output, recorded before the step counts as applied. */
  readonly output: string;
}

/** The last durable checkpoint: which step applied and the digest it produced. */
export interface DurableCheckpoint {
  /** The zero-based index of the last applied step. */
  readonly step: number;
  /** That step's id. */
  readonly id: string;
  /** SHA-256 of that step's output. */
  readonly output: string;
  /** SHA-256 over the step, id, and output of this checkpoint. */
  readonly checksum: string;
}

/** One step's identity and output in a final receipt. */
export interface DurableReceiptStep {
  readonly id: string;
  readonly output: string;
}

/** The deterministic receipt a finished durable task records. */
export interface DurableReceipt {
  /** The task the receipt belongs to. */
  readonly taskId: string;
  /** The input snapshot every step ran against. */
  readonly snapshot: string;
  /** The applied steps, in order. */
  readonly steps: readonly DurableReceiptStep[];
  /** SHA-256 over the task, snapshot, and steps; two equal runs produce the same digest. */
  readonly digest: string;
}

/** A live lease over one task, with the caller's explicit time. */
export interface DurableLease {
  /** The one agent allowed to advance the task. */
  readonly owner: string;
  /** Increases by one each time a new owner takes the lease. */
  readonly generation: number;
  /** Milliseconds since the epoch, supplied by the caller. */
  readonly issuedAt: number;
  /** When the lease stops being renewable; `nowMs >= expiresAt` is expired. */
  readonly expiresAt: number;
}

/** An externally visible effect a step has already caused. */
export type DurableEffectKind = "edit" | "proposal" | "receipt";

/** One recorded effect, keyed by a stable idempotency key so a retry never repeats it. */
export interface DurableEffect {
  /** The stable key that identifies the request that caused the effect. */
  readonly key: string;
  /** What kind of effect it was. */
  readonly kind: DurableEffectKind;
  /** A reference to the edit, proposal, or receipt. */
  readonly ref: string;
}

/** The complete durable state of one task. */
export interface DurableTaskState {
  /** The state document version, always `1`. */
  readonly version: DurableTaskVersion;
  /** The registered task id this state belongs to. */
  readonly taskId: string;
  /** The task goal, in one sentence. */
  readonly goal: string;
  /** The zero-based index of the next step to apply. */
  readonly step: number;
  /** The input snapshot id every step is pinned to. */
  readonly snapshot: string;
  /** The approval policy the work runs under. */
  readonly policy: string;
  /** The lifecycle status. */
  readonly status: DurableTaskStatus;
  /** Every applied step, in order. */
  readonly steps: readonly DurableStepRecord[];
  /** The last checkpoint, or `null` before the first step succeeds. */
  readonly checkpoint: DurableCheckpoint | null;
  /** The final receipt, present exactly when `status` is `done`. */
  readonly receipt: DurableReceipt | null;
  /** The current lease, or `null` when no owner holds the task. */
  readonly lease: DurableLease | null;
  /** True once a caller asked the task to stop at the next checkpoint. */
  readonly cancelRequested: boolean;
  /** Why cancellation was requested, or `null`. */
  readonly cancelReason: string | null;
  /** Applied external effects, keyed by idempotency key. */
  readonly effects: readonly DurableEffect[];
  /** SHA-256 over the state without this field. */
  readonly checksum: string;
}

/** The result of parsing a durable state document. */
export interface DurableStateParseResult {
  /** The validated state; present exactly when `problems` is empty. */
  readonly state?: DurableTaskState;
  /** Every reason the document cannot be resumed; empty when it can. */
  readonly problems: readonly TaskProblem[];
}
