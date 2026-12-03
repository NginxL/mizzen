/**
 * Reads a durable task and detects a corrupt state before anything resumes.
 *
 * The state file is authoritative. When it is missing, unparseable, or fails its checksum or
 * schema, the read reports an explicit failure and suggests the last healthy checkpoint copy. A
 * corrupt task is never returned as a healthy state, so a caller cannot report it as successful.
 */
import type { DurableTaskState } from "../contracts/durable.ts";
import type { TaskProblem } from "../contracts/task.ts";
import {
  durableCheckpointPath,
  durableStatePath,
  readDurableStateFile,
} from "./durable-store.ts";

/** What one recovery read found. */
export interface DurableRecoveryResult {
  /** The healthy current state; present exactly when `problems` is empty. */
  readonly state?: DurableTaskState;
  /** The last healthy checkpoint copy, present only when the current state is corrupt. */
  readonly checkpoint?: DurableTaskState;
  /** Why the current state cannot resume; empty when it is healthy. */
  readonly problems: readonly TaskProblem[];
}

/** Reads the current state, or reports corruption and the last healthy checkpoint. */
export async function readDurableTask(
  root: string,
  taskId: string,
): Promise<DurableRecoveryResult> {
  const current = await readDurableStateFile(durableStatePath(root, taskId));
  if (current.state !== undefined) return { state: current.state, problems: [] };

  const copy = await readDurableStateFile(durableCheckpointPath(root, taskId));
  const problems: TaskProblem[] = [...current.problems];
  if (copy.state !== undefined) {
    problems.push({
      path: "",
      code: "durable.state-corrupt",
      message: `The current state cannot be resumed (${current.problems.map((problem) => problem.code).join(", ")}); the last healthy checkpoint is step ${copy.state.step} \`${copy.state.checkpoint?.id ?? "none"}\`.`,
    });
    return { checkpoint: copy.state, problems };
  }

  problems.push(
    ...copy.problems.map((problem) => ({
      ...problem,
      code: "durable.checkpoint-corrupt",
      message: `The checkpoint copy ${problem.message}`,
    })),
  );
  return { problems };
}
