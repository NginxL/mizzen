/**
 * Idempotent effects and the final receipt: a retry reuses the step and tool-call key, so one
 * request records one edit, proposal, or receipt even when the network or command repeats.
 *
 * Keys are derived from the task, step, and tool-call ids; no clock, path, or random value enters
 * them. A repeated key with the same effect returns the state unchanged, while a repeated key with
 * a different effect is a conflict instead of a silent duplicate.
 */
import type {
  DurableEffect,
  DurableEffectKind,
  DurableReceipt,
  DurableTaskState,
} from "../contracts/durable.ts";
import type { TaskProblem } from "../contracts/task.ts";
import { sha256 } from "../data/lock.ts";
import { durableReceiptDigest, durableIsTerminal, parseDurableTaskState, sealDurableState } from "./durable.ts";
import {
  durableLeaseProblems,
  type DurableLeaseGuard,
  type DurableStateResult,
} from "./durable-lease.ts";

/** What one externally visible effect supplies. */
export interface DurableEffectInput {
  /** The step that caused the effect. */
  readonly step: string;
  /** The tool call id inside that step; a retry reuses it. */
  readonly call: string;
  /** What kind of effect it is. */
  readonly kind: DurableEffectKind;
  /** A reference to the edit, proposal, or receipt. */
  readonly ref: string;
}

/** The result of recording one effect. */
export interface DurableEffectResult extends DurableStateResult {
  /** True when this call recorded the effect; false when it returned the existing one. */
  readonly applied: boolean;
}

/** The result of finishing a task. */
export interface DurableFinishResult extends DurableStateResult {
  /** True when this call produced the receipt; false when the same receipt already existed. */
  readonly created: boolean;
}

/** The stable key of one tool call: task, step, and call id, never a clock or a retry counter. */
export function durableEffectKey(taskId: string, step: string, call: string): string {
  return sha256(`mizzen-durable-effect\0${taskId}\0${step}\0${call}`);
}

/** Records one effect under its stable key, or returns the effect already recorded. */
export function recordDurableEffect(
  state: DurableTaskState,
  input: DurableEffectInput,
  guard: DurableLeaseGuard,
): DurableEffectResult {
  const problems: TaskProblem[] = [...durableLeaseProblems(state, guard)];
  if (durableIsTerminal(state.status)) {
    problems.push({
      path: "/status",
      code: "durable.terminal",
      message: `Task \`${state.taskId}\` is \`${state.status}\`; a terminal task records no new effect.`,
    });
  }
  const step = input.step.trim();
  const call = input.call.trim();
  const ref = input.ref.trim();
  if (step === "") {
    problems.push({
      path: "/effect/step",
      code: "durable.effect-step",
      message: "An effect needs the non-empty step that caused it.",
    });
  }
  if (call === "") {
    problems.push({
      path: "/effect/call",
      code: "durable.effect-call",
      message: "An effect needs a non-empty tool-call id; a retry reuses it.",
    });
  }
  if (ref === "") {
    problems.push({
      path: "/effect/ref",
      code: "durable.effect-ref",
      message: "An effect needs a non-empty reference to what it changed.",
    });
  }
  if (problems.length > 0) return { applied: false, problems };

  const key = durableEffectKey(state.taskId, step, call);
  const existing = state.effects.find((effect) => effect.key === key);
  if (existing !== undefined) {
    if (existing.kind === input.kind && existing.ref === ref) {
      return { state, applied: false, problems: [] };
    }
    return {
      applied: false,
      problems: [
        {
          path: "/effect",
          code: "durable.effect-conflict",
          message: `Tool call \`${call}\` already recorded a \`${existing.kind}\` effect; it cannot also record a \`${input.kind}\` effect.`,
        },
      ],
    };
  }

  const effect: DurableEffect = { key, kind: input.kind, ref };
  const parsed = parseDurableTaskState(
    sealDurableState({ ...state, effects: [...state.effects, effect] }),
  );
  return parsed.state === undefined
    ? { applied: false, problems: parsed.problems }
    : { state: parsed.state, applied: true, problems: [] };
}

/** Finishes a task with one deterministic receipt; a repeated finish returns the same one. */
export function finishDurableTask(
  state: DurableTaskState,
  guard: DurableLeaseGuard,
): DurableFinishResult {
  const problems: TaskProblem[] = [...durableLeaseProblems(state, guard)];
  if (problems.length > 0) return { created: false, problems };

  if (state.status === "done") {
    return { state, created: false, problems: [] };
  }
  if (state.status === "cancelled" || state.status === "failed") {
    return {
      created: false,
      problems: [
        {
          path: "/status",
          code: "durable.terminal",
          message: `Task \`${state.taskId}\` is \`${state.status}\`; it cannot finish with a receipt.`,
        },
      ],
    };
  }

  const steps = state.steps.map((step) => ({ id: step.id, output: step.output }));
  const receipt: DurableReceipt = {
    taskId: state.taskId,
    snapshot: state.snapshot,
    steps,
    digest: durableReceiptDigest(state.taskId, state.snapshot, steps),
  };
  const parsed = parseDurableTaskState(sealDurableState({ ...state, status: "done", receipt }));
  return parsed.state === undefined
    ? { created: false, problems: parsed.problems }
    : { state: parsed.state, created: true, problems: [] };
}
