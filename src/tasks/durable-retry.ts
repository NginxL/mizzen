/**
 * Replayable retry eligibility and bounded backoff for one durable step.
 *
 * The retry decision uses only the stable error code, the number of attempts already made, and an
 * explicit policy seed. No clock, random source, or platform value changes the schedule, so a
 * replay with the same inputs produces the same delays. The delay is a bounded exponential window
 * with a deterministic jitter inside its upper half.
 */
import { sha256 } from "../data/lock.ts";

/** What a step may retry and how long it waits between attempts. */
export interface DurableRetryPolicy {
  /** Total attempts including the first; 1 means no retry. */
  readonly maxAttempts: number;
  /** The first retry window in milliseconds. */
  readonly baseDelayMs: number;
  /** The largest retry window in milliseconds. */
  readonly maxDelayMs: number;
  /** Stable error codes that may retry; anything else stops at once. */
  readonly retryable: readonly string[];
  /** Explicit seed for the deterministic jitter, so replay is reproducible. */
  readonly seed: number;
}

/** One retry decision. */
export interface DurableRetryDecision {
  /** True when another attempt is allowed. */
  readonly retry: boolean;
  /** The attempt number already made, starting at 1 for the first failure. */
  readonly attempt: number;
  /** The deterministic wait before the next attempt; 0 when no retry is allowed. */
  readonly delayMs: number;
  /** Why the decision went this way, for a receipt or a log. */
  readonly reason: string;
}

/** A step failure that carries a stable code the retry policy can read. */
export class DurableStepError extends Error {
  /** The stable error code, such as `network` or `rate-limit`. */
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DurableStepError";
    this.code = code;
  }
}

/** Decides whether one failure may retry and how long the next attempt waits. */
export function retryDecision(
  policy: DurableRetryPolicy,
  code: string,
  attempt: number,
): DurableRetryDecision {
  if (
    !Number.isInteger(policy.maxAttempts) ||
    policy.maxAttempts < 1 ||
    !Number.isInteger(policy.baseDelayMs) ||
    policy.baseDelayMs < 0 ||
    !Number.isInteger(policy.maxDelayMs) ||
    policy.maxDelayMs < 0 ||
    !Number.isInteger(policy.seed)
  ) {
    return { retry: false, attempt, delayMs: 0, reason: "The retry policy has an invalid limit, delay, or seed." };
  }
  if (!Number.isInteger(attempt) || attempt < 1) {
    return { retry: false, attempt, delayMs: 0, reason: "The attempt count must be a positive whole number." };
  }
  if (!policy.retryable.includes(code)) {
    return { retry: false, attempt, delayMs: 0, reason: `Error code \`${code}\` is not retryable.` };
  }
  if (attempt >= policy.maxAttempts) {
    return { retry: false, attempt, delayMs: 0, reason: `Attempt ${attempt} reached the limit of ${policy.maxAttempts}.` };
  }
  return {
    retry: true,
    attempt,
    delayMs: backoffDelay(policy, code, attempt),
    reason: `Error code \`${code}\` may retry after attempt ${attempt}.`,
  };
}

/** Every decision for a run of consecutive failures with one code, in attempt order. */
export function retrySchedule(
  policy: DurableRetryPolicy,
  code: string,
  failures: number,
): readonly DurableRetryDecision[] {
  const decisions: DurableRetryDecision[] = [];
  for (let attempt = 1; attempt <= Math.max(0, Math.floor(failures)); attempt += 1) {
    decisions.push(retryDecision(policy, code, attempt));
  }
  return decisions;
}

/** The stable code of a thrown step error, or a generic code for anything else. */
export function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.trim() !== "" ? code : "durable.step-failed";
}

/** A bounded exponential window with deterministic jitter in its upper half. */
function backoffDelay(policy: DurableRetryPolicy, code: string, attempt: number): number {
  const exponential = policy.baseDelayMs * 2 ** (attempt - 1);
  const cap = Math.min(policy.maxDelayMs, exponential);
  if (cap <= 0) return 0;
  const fraction =
    Number.parseInt(sha256(`mizzen-durable-retry\0${policy.seed}\0${code}\0${attempt}`).slice(0, 8), 16) /
    0x1_0000_0000;
  const low = Math.floor(cap / 2);
  return low + Math.floor((cap - low) * fraction);
}
