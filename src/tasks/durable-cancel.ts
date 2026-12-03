/**
 * Cancellation for a durable task: a request stops the next checkpoint, and a cancel records the
 * terminal status while keeping every applied step and the last checkpoint recoverable.
 *
 * A request is not itself terminal. A runner that sees the flag after the step in flight finishes
 * records `cancelled` and writes that state; the last completed step stays verifiable. Both calls
 * are idempotent for the same reason, so a repeated cancel creates no second record.
 */
import type { DurableTaskState } from "../contracts/durable.ts";
import type { TaskProblem } from "../contracts/task.ts";
import { parseDurableTaskState, sealDurableState } from "./durable.ts";
import type { DurableStateResult } from "./durable-lease.ts";

/** Marks the task to stop at the next checkpoint, without discarding completed steps. */
export function requestDurableCancel(state: DurableTaskState, reason: string): DurableStateResult {
  const text = reason.trim();
  if (state.status === "done" || state.status === "failed") {
    return { problems: [terminalProblem(state)] };
  }
  if (state.status === "cancelled") return { state, problems: [] };
  if (text === "") return { problems: [emptyReason()] };
  return parseState({ ...state, cancelRequested: true, cancelReason: text });
}

/** Records the terminal cancelled status, keeping the last checkpoint and applied steps. */
export function cancelDurableTask(state: DurableTaskState, reason: string): DurableStateResult {
  const text = reason.trim();
  if (state.status === "done" || state.status === "failed") {
    return { problems: [terminalProblem(state)] };
  }
  if (state.status === "cancelled") return { state, problems: [] };
  if (text === "") return { problems: [emptyReason()] };
  return parseState({
    ...state,
    status: "cancelled",
    cancelRequested: true,
    cancelReason: text,
  });
}

/** The problem a terminal task returns for a new cancellation. */
function terminalProblem(state: DurableTaskState): TaskProblem {
  return {
    path: "/status",
    code: "durable.terminal",
    message: `Task \`${state.taskId}\` is \`${state.status}\`; it cannot be cancelled again.`,
  };
}

/** The problem an empty reason produces. */
function emptyReason(): TaskProblem {
  return {
    path: "/cancelReason",
    code: "durable.cancel-reason",
    message: "Cancellation needs a non-empty reason.",
  };
}

/** Seals and parses a state, returning it only when every rule holds. */
function parseState(state: DurableTaskState): DurableStateResult {
  const parsed = parseDurableTaskState(sealDurableState(state));
  return parsed.state === undefined ? { problems: parsed.problems } : { state: parsed.state, problems: [] };
}
