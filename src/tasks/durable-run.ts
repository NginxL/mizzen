/**
 * Runs a durable task from whatever its last checkpoint already applied.
 *
 * The plan is supplied by the caller, so the runner never guesses what to do. Every applied step
 * must be an unchanged prefix of the plan; the runner skips exactly those and starts at the next
 * one. A fresh process acquires or renews the lease, each successful step is committed atomically,
 * and the final step finishes the task with one deterministic receipt.
 *
 * `nowMs` is a caller-supplied function, so replay can pass fixed times. Nothing here reads a
 * system clock, a random source, or a path outside the durable folder.
 */
import type { DurableTaskState } from "../contracts/durable.ts";
import type { TaskProblem } from "../contracts/task.ts";
import { cancelDurableTask, requestDurableCancel } from "./durable-cancel.ts";
import { errorCodeOf, retryDecision, type DurableRetryPolicy } from "./durable-retry.ts";
import { finishDurableTask } from "./durable-effects.ts";
import {
  acquireDurableLease,
  durableLeaseIsLive,
  renewDurableLease,
  type DurableLeaseGuard,
} from "./durable-lease.ts";
import {
  commitDurableStep,
  durableStatePath,
  readDurableStateFile,
  saveDurableState,
} from "./durable-store.ts";
import { parseDurableTaskState } from "./durable.ts";

/** One step the task plan can run. */
export interface DurableStepDefinition {
  /** The stable step id recorded in the state. */
  readonly id: string;
  /** Produces the SHA-256 of the step output; a throw stops the process before the checkpoint. */
  readonly run: (state: DurableTaskState) => string | Promise<string>;
}

/** What one run needs. */
export interface DurableRunOptions {
  /** The site root whose `.mizzen/agent/durable` folder holds the state. */
  readonly root: string;
  /** The state read from disk, or a fresh one. */
  readonly state: DurableTaskState;
  /** The ordered step plan; applied steps must be a prefix of it. */
  readonly plan: readonly DurableStepDefinition[];
  /** The one agent that may advance the task. */
  readonly owner: string;
  /** The lease lifetime in milliseconds, from the caller. */
  readonly leaseTtlMs: number;
  /** The caller's current time; called once per lease and step. */
  readonly nowMs: () => number;
  /** Retry eligibility and backoff; absent means one attempt per step. */
  readonly retry?: DurableRetryPolicy;
  /** The caller's wait between attempts; absent skips the wait but keeps the schedule. */
  readonly sleep?: (delayMs: number) => void | Promise<void>;
}

/** What one run produced. */
export interface DurableRunResult {
  /** The state after the run, including any lease renewal. */
  readonly state?: DurableTaskState;
  /** Steps applied during this run, in order. */
  readonly applied: readonly string[];
  /** Steps already applied before this run, in order. */
  readonly skipped: readonly string[];
  /** True when a cancellation request stopped the run at a checkpoint boundary. */
  readonly cancelled: boolean;
  /** Why the run stopped; empty on success. */
  readonly problems: readonly TaskProblem[];
}

/** Resumes from the last checkpoint and runs only the steps that are still pending. */
export async function runDurableTask(options: DurableRunOptions): Promise<DurableRunResult> {
  const parsed = parseDurableTaskState(options.state);
  if (parsed.state === undefined) {
    return { applied: [], skipped: [], cancelled: false, problems: parsed.problems };
  }
  let state = parsed.state;

  const planProblems = checkPlan(state, options.plan);
  if (planProblems.length > 0) {
    return { applied: [], skipped: [], cancelled: false, problems: planProblems };
  }

  const leased = await ensureLease(state, options);
  if (leased.state === undefined) {
    return { applied: [], skipped: [], cancelled: false, problems: leased.problems };
  }
  state = leased.state;

  const skipped = state.steps.map((step) => step.id);
  const applied: string[] = [];
  if (state.cancelRequested) {
    return finalizeCancel(options.root, state, applied, skipped);
  }

  for (let index = state.step; index < options.plan.length; index += 1) {
    if (state.cancelRequested) break;
    const definition = options.plan[index]!;
    const attempt = await attemptStep(definition, state, options, index);
    if (!attempt.ok) {
      return { state, applied, skipped, cancelled: false, problems: attempt.problems };
    }
    const output = attempt.output;

    const requested = await observedCancellation(options.root, state);
    if (requested !== undefined) state = requested;

    const guard: DurableLeaseGuard = { owner: options.owner, nowMs: options.nowMs() };
    const committed = await commitDurableStep(options.root, state, { id: definition.id, output }, guard);
    if (committed.state === undefined) {
      return { state, applied, skipped, cancelled: false, problems: committed.problems };
    }
    state = committed.state;
    applied.push(definition.id);
    if (state.cancelRequested) break;

    const after = await observedCancellation(options.root, state);
    if (after !== undefined) {
      state = after;
      if (state.cancelRequested) break;
    }
  }

  if (state.cancelRequested) {
    return finalizeCancel(options.root, state, applied, skipped);
  }

  if (state.status !== "done") {
    const guard: DurableLeaseGuard = { owner: options.owner, nowMs: options.nowMs() };
    const finished = finishDurableTask(state, guard);
    if (finished.state === undefined) {
      return { state, applied, skipped, cancelled: false, problems: finished.problems };
    }
    state = finished.state;
    await saveDurableState(options.root, state);
  }

  return { state, applied, skipped, cancelled: false, problems: [] };
}

/** Records the terminal cancelled status and returns the last recoverable state. */
async function finalizeCancel(
  root: string,
  state: DurableTaskState,
  applied: readonly string[],
  skipped: readonly string[],
): Promise<DurableRunResult> {
  const cancelled = cancelDurableTask(state, state.cancelReason ?? "Cancellation requested.");
  if (cancelled.state === undefined) {
    return { state, applied, skipped, cancelled: true, problems: cancelled.problems };
  }
  await saveDurableState(root, cancelled.state);
  return { state: cancelled.state, applied, skipped, cancelled: true, problems: [] };
}

/** Reads a cancellation another process wrote, and merges it into the running state. */
async function observedCancellation(
  root: string,
  state: DurableTaskState,
): Promise<DurableTaskState | undefined> {
  const observed = await readDurableStateFile(durableStatePath(root, state.taskId));
  if (observed.state === undefined || !observed.state.cancelRequested) return undefined;
  const requested = requestDurableCancel(state, observed.state.cancelReason ?? "Cancellation requested.");
  return requested.state ?? state;
}


/** Runs one step with the policy's retries, returning the output or the final refusal. */
async function attemptStep(
  definition: DurableStepDefinition,
  state: DurableTaskState,
  options: DurableRunOptions,
  index: number,
): Promise<{ readonly ok: true; readonly output: string } | { readonly ok: false; readonly problems: readonly TaskProblem[] }> {
  let attempt = 0;
  for (;;) {
    try {
      return { ok: true, output: await definition.run(state) };
    } catch (error) {
      attempt += 1;
      const code = errorCodeOf(error);
      const decision = options.retry === undefined ? undefined : retryDecision(options.retry, code, attempt);
      if (decision === undefined || !decision.retry) {
        return {
          ok: false,
          problems: [
            {
              path: `/steps/${index}`,
              code: "durable.step-failed",
              message: `Step \`${definition.id}\` stopped after ${attempt} attempt(s): ${error instanceof Error ? error.message : String(error)} (${code}).`,
            },
          ],
        };
      }
      if (options.sleep !== undefined) await options.sleep(decision.delayMs);
    }
  }
}

/** Checks that the applied steps are an unchanged prefix of the plan. */
export function checkPlan(
  state: DurableTaskState,
  plan: readonly DurableStepDefinition[],
): readonly TaskProblem[] {
  const problems: TaskProblem[] = [];
  const seen = new Set<string>();
  plan.forEach((step, index) => {
    if (step.id.trim() === "") {
      problems.push({
        path: `/plan/${index}/id`,
        code: "durable.plan-step",
        message: `Plan step ${index} needs a non-empty id.`,
      });
    }
    if (seen.has(step.id)) {
      problems.push({
        path: `/plan/${index}/id`,
        code: "durable.plan-duplicate",
        message: `Plan step \`${step.id}\` repeats; a step applies once.`,
      });
    }
    seen.add(step.id);
  });

  state.steps.forEach((step, index) => {
    if (plan[index]?.id !== step.id) {
      problems.push({
        path: `/steps/${index}/id`,
        code: "durable.plan-mismatch",
        message: `The state applied step \`${step.id}\` at position ${index}, but the plan names \`${plan[index]?.id ?? "nothing"}\`; resume with the original plan.`,
      });
    }
  });
  return problems;
}

/** Acquires or renews the lease this run needs. */
async function ensureLease(
  state: DurableTaskState,
  options: DurableRunOptions,
): Promise<{ readonly state?: DurableTaskState; readonly problems: readonly TaskProblem[] }> {
  const owner = options.owner;
  const nowMs = options.nowMs();
  const current = state.lease;
  const renewed =
    current !== null && current.owner === owner && durableLeaseIsLive(state, nowMs)
      ? renewDurableLease(state, { owner, nowMs, ttlMs: options.leaseTtlMs })
      : acquireDurableLease(state, { owner, nowMs, ttlMs: options.leaseTtlMs });
  if (renewed.state === undefined) return { problems: renewed.problems };
  try {
    await saveDurableState(options.root, renewed.state);
  } catch (error) {
    return {
      problems: [
        {
          path: "",
          code: "durable.write",
          message: `Cannot save the renewed lease: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  return { state: renewed.state, problems: [] };
}
