/**
 * The atomic on-disk half of a durable task: after each successful step, write the sealed state and
 * a checkpoint copy beside it, each through a staging folder and one rename.
 *
 * A reader never sees a partial document. An interrupted write leaves the previous state and the
 * previous checkpoint byte-identical, so a new process always has a healthy checkpoint to resume
 * from. Paths are derived from the task id alone; no clock or local name enters a file name.
 */
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  DurableStepRecord,
  DurableTaskState,
} from "../contracts/durable.ts";
import type { TaskProblem } from "../contracts/task.ts";
import {
  durableCheckpointOf,
  durableIsTerminal,
  durableStepKey,
  parseDurableTaskState,
  sealDurableState,
} from "./durable.ts";
import { durableLeaseProblems, type DurableLeaseGuard } from "./durable-lease.ts";

/** Folder under a site root that holds durable task states. */
export const DURABLE_STATE_DIR = ".mizzen/agent/durable";

/** What one successful step supplies. */
export interface DurableStepInput {
  /** The stable step id from the plan. */
  readonly id: string;
  /** SHA-256 of the step output. */
  readonly output: string;
}

/** A write hook, used by a test to simulate a process stopping before the rename. */
export interface DurableWriteOptions {
  /** Runs after the staged bytes are written and before the rename. Throwing aborts the write. */
  readonly beforeRename?: (target: string) => void | Promise<void>;
}

/** The result of recording one step. */
export interface DurableCommitResult {
  /** The next state; present exactly when `problems` is empty. */
  readonly state?: DurableTaskState;
  /** Files the write replaced, when it reached the disk. */
  readonly written?: readonly string[];
  /** Why the step or write was refused; empty on success. */
  readonly problems: readonly TaskProblem[];
}

/** The absolute path of a task's durable state. */
export function durableStatePath(root: string, taskId: string): string {
  return join(root, DURABLE_STATE_DIR, `${taskId}.json`);
}

/** The absolute path of the checkpoint copy a recovery reads when the state file is corrupt. */
export function durableCheckpointPath(root: string, taskId: string): string {
  return join(root, DURABLE_STATE_DIR, `${taskId}.checkpoint.json`);
}

/** Records one successful step and writes the state and checkpoint atomically. */
export async function commitDurableStep(
  root: string,
  state: DurableTaskState,
  step: DurableStepInput,
  guard: DurableLeaseGuard,
  options: DurableWriteOptions = {},
): Promise<DurableCommitResult> {
  const recorded = recordDurableStep(state, step, guard);
  if (recorded.state === undefined) return { problems: recorded.problems };
  const written = await saveDurableState(root, recorded.state, options);
  return { state: recorded.state, written, problems: [] };
}

/** Records one successful step in memory, without touching the disk. */
export function recordDurableStep(
  state: DurableTaskState,
  step: DurableStepInput,
  guard: DurableLeaseGuard,
): DurableCommitResult {
  const problems: TaskProblem[] = [...durableLeaseProblems(state, guard)];
  if (durableIsTerminal(state.status)) {
    problems.push({
      path: "/status",
      code: "durable.terminal",
      message: `Task \`${state.taskId}\` is \`${state.status}\`; a terminal task records no new step.`,
    });
  }

  const id = step.id.trim();
  if (id === "" || id.length > 1000) {
    problems.push({
      path: "/step/id",
      code: "durable.step-id",
      message: "A step needs a non-empty id of at most 1000 characters.",
    });
  }
  if (state.steps.some((earlier) => earlier.id === id)) {
    problems.push({
      path: "/step/id",
      code: "durable.step-duplicate",
      message: `Step \`${id}\` already applied; a step applies once and a retry reuses its output.`,
    });
  }
  if (!isHash(step.output)) {
    problems.push({
      path: "/step/output",
      code: "durable.step-output",
      message: "A step output must be a 64-character lowercase SHA-256 digest.",
    });
  }
  if (problems.length > 0) return { problems };

  const record: DurableStepRecord = {
    id,
    index: state.step,
    idempotencyKey: durableStepKey(state.taskId, state.step, id),
    output: step.output,
  };
  const next = sealDurableState({
    ...state,
    status: state.status === "ready" ? "running" : state.status,
    step: state.step + 1,
    steps: [...state.steps, record],
    checkpoint: durableCheckpointOf(record),
  });
  const parsed = parseDurableTaskState(next);
  return parsed.state === undefined ? { problems: parsed.problems } : { state: parsed.state, problems: [] };
}

/** Writes the sealed state first, then its checkpoint copy, each atomically. */
export async function saveDurableState(
  root: string,
  state: DurableTaskState,
  options: DurableWriteOptions = {},
): Promise<readonly string[]> {
  const parsed = parseDurableTaskState(state);
  if (parsed.state === undefined) throw new Error(parsed.problems.map((problem) => problem.message).join(" "));

  const written: string[] = [];
  const statePath = durableStatePath(root, state.taskId);
  await writeTextAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`, options.beforeRename);
  written.push(statePath);
  if (state.checkpoint !== null) {
    const checkpointPath = durableCheckpointPath(root, state.taskId);
    await writeTextAtomic(checkpointPath, `${JSON.stringify(state, null, 2)}\n`, options.beforeRename);
    written.push(checkpointPath);
  }
  return written;
}

/** Reads one durable state file and parses it. */
export async function readDurableStateFile(
  path: string,
): Promise<{ readonly state?: DurableTaskState; readonly problems: readonly TaskProblem[] }> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    return {
      problems: [
        {
          path: "",
          code: "durable.read",
          message: `Cannot read \`${path}\`: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {
      problems: [
        {
          path: "",
          code: "durable.json",
          message: `\`${path}\` is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  return parseDurableTaskState(value);
}

/** Writes text beside its target, then renames it into place. */
async function writeTextAtomic(
  target: string,
  contents: string,
  beforeRename?: (target: string) => void | Promise<void>,
): Promise<void> {
  const folder = dirname(target);
  await mkdir(folder, { recursive: true });
  const staging = await mkdtemp(join(folder, ".durable-"));
  try {
    const temporary = join(staging, "payload");
    await writeFile(temporary, contents, "utf8");
    if (beforeRename !== undefined) await beforeRename(target);
    await rename(temporary, target);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** True for a 64-character lowercase SHA-256 digest. */
function isHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}
