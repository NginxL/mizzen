/**
 * The deterministic half of the durable task state: validate, seal, and start one state document.
 *
 * A state is accepted only when its shape, checksum, step order, checkpoint, receipt, cancellation,
 * and effect keys agree. An incomplete document is refused rather than guessed at, so a process
 * never resumes work from a state that cannot prove what already happened. Nothing here reads a
 * clock or a file: the caller supplies every value and receives the same document back.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { ErrorObject } from "ajv";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import type {
  DurableCheckpoint,
  DurableReceipt,
  DurableReceiptStep,
  DurableStateParseResult,
  DurableStepRecord,
  DurableTaskState,
  DurableTaskStatus,
} from "../contracts/durable.ts";
import type { TaskDocument, TaskProblem } from "../contracts/task.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";

/** The only durable task state version. */
export const DURABLE_TASK_VERSION = 1;

/** Every durable lifecycle status. */
export const DURABLE_TASK_STATUSES = ["ready", "running", "done", "cancelled", "failed"] as const;

/** The statuses a durable task cannot leave. */
export const DURABLE_TERMINAL_STATUSES = ["done", "cancelled", "failed"] as const;

// ajv is CommonJS: its default export is the class at run time, but its types name it.
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const schema = JSON.parse(
  readFileSync(new URL("../../schema/durable-task-state.schema.json", import.meta.url), "utf8"),
) as object;
const validateShape = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

/** SHA-256 over a state without its `checksum` field. */
export function durableChecksum(state: Omit<DurableTaskState, "checksum">): string {
  return sha256(canonicalJson(state));
}

/** Returns the state with the checksum its content requires. */
export function sealDurableState(
  state: Omit<DurableTaskState, "checksum"> | DurableTaskState,
): DurableTaskState {
  const { checksum: _checksum, ...rest } = state as DurableTaskState;
  return { ...rest, checksum: durableChecksum(rest) };
}

/** The stable idempotency key of one step: task, position, and step id, never a clock. */
export function durableStepKey(taskId: string, index: number, id: string): string {
  return sha256(`mizzen-durable-step\0${taskId}\0${index}\0${id}`);
}

/** The checkpoint a successful step records, with the digest it produced. */
export function durableCheckpointOf(step: DurableStepRecord): DurableCheckpoint {
  const basis = { step: step.index, id: step.id, output: step.output };
  return { ...basis, checksum: sha256(canonicalJson(basis)) };
}

/** The digest a receipt over these steps will carry. */
export function durableReceiptDigest(
  taskId: string,
  snapshot: string,
  steps: readonly DurableReceiptStep[],
): string {
  return sha256(canonicalJson({ taskId, snapshot, steps }));
}

/** Starts one durable state from a registered task and the policy its work runs under. */
export function startDurableTask(task: TaskDocument, policy: string): DurableStateParseResult {
  return parseDurableTaskState(
    sealDurableState({
      version: DURABLE_TASK_VERSION,
      taskId: task.id,
      goal: task.goal,
      step: 0,
      snapshot: task.snapshot.id,
      policy: policy.trim(),
      status: "ready",
      steps: [],
      checkpoint: null,
      receipt: null,
      lease: null,
      cancelRequested: false,
      cancelReason: null,
      effects: [],
    }),
  );
}

/** Parses an already-decoded JSON value such as `JSON.parse(text)` into a resumable state. */
export function parseDurableTaskState(value: unknown): DurableStateParseResult {
  if (!validateShape(value)) {
    return { problems: schemaProblems(validateShape.errors ?? []) };
  }
  const state = value as DurableTaskState;
  const problems = checkState(state);
  return problems.length === 0 ? { state, problems } : { problems };
}

/** Every cross-field rule the shape alone cannot state. */
function checkState(state: DurableTaskState): readonly TaskProblem[] {
  const problems: TaskProblem[] = [];

  if (durableChecksum(withoutChecksum(state)) !== state.checksum) {
    problems.push({
      path: "/checksum",
      code: "durable.checksum",
      message: "The state checksum does not match its content; read the last healthy checkpoint instead.",
    });
  }

  if (state.step !== state.steps.length) {
    problems.push({
      path: "/step",
      code: "durable.step-count",
      message: `Step ${state.step} names the next step, but ${state.steps.length} step(s) are applied.`,
    });
  }

  const ids = new Set<string>();
  const keys = new Set<string>();
  state.steps.forEach((step, index) => {
    if (step.index !== index) {
      problems.push({
        path: `/steps/${index}/index`,
        code: "durable.step-index",
        message: `Step ${index} records index ${step.index}; applied steps must be ordered from 0 without gaps.`,
      });
    }
    if (ids.has(step.id) || keys.has(step.idempotencyKey)) {
      problems.push({
        path: `/steps/${index}/idempotencyKey`,
        code: "durable.step-duplicate",
        message: `Step \`${step.id}\` repeats an earlier step or idempotency key; a step applies once.`,
      });
    }
    ids.add(step.id);
    keys.add(step.idempotencyKey);
  });

  const last = state.steps[state.steps.length - 1];
  if (state.checkpoint === null) {
    if (state.steps.length > 0) {
      problems.push({
        path: "/checkpoint",
        code: "durable.checkpoint-missing",
        message: "A state with applied steps needs its last checkpoint; resume from the last healthy checkpoint instead.",
      });
    }
  } else if (last === undefined) {
    problems.push({
      path: "/checkpoint",
      code: "durable.checkpoint-empty",
      message: "A checkpoint cannot exist before the first step applies.",
    });
  } else {
    if (state.checkpoint.step !== last.index || state.checkpoint.id !== last.id) {
      problems.push({
        path: "/checkpoint",
        code: "durable.checkpoint-step",
        message: `The checkpoint names step ${state.checkpoint.step} \`${state.checkpoint.id}\`, but the last applied step is ${last.index} \`${last.id}\`.`,
      });
    }
    if (state.checkpoint.output !== last.output) {
      problems.push({
        path: "/checkpoint/output",
        code: "durable.checkpoint-output",
        message: "The checkpoint output digest does not match the step it records.",
      });
    }
    if (state.checkpoint.checksum !== durableCheckpointOf(last).checksum) {
      problems.push({
        path: "/checkpoint/checksum",
        code: "durable.checkpoint-checksum",
        message: "The checkpoint checksum does not match its step and output.",
      });
    }
  }

  if (state.status === "done" && state.receipt === null) {
    problems.push({
      path: "/receipt",
      code: "durable.receipt-missing",
      message: "A done task needs the deterministic receipt of its applied steps.",
    });
  } else if (state.status !== "done" && state.receipt !== null) {
    problems.push({
      path: "/receipt",
      code: "durable.receipt-status",
      message: `A receipt belongs only to a done task; this state is \`${state.status}\`.`,
    });
  }
  if (state.receipt !== null) {
    problems.push(...checkReceipt(state, state.receipt));
  }

  if (state.status === "cancelled" && !state.cancelRequested) {
    problems.push({
      path: "/cancelRequested",
      code: "durable.cancel-state",
      message: "A cancelled task must record the cancellation request that stopped it.",
    });
  }
  if (state.cancelRequested && state.cancelReason === null) {
    problems.push({
      path: "/cancelReason",
      code: "durable.cancel-reason",
      message: "A cancellation request needs a non-empty reason.",
    });
  }
  if (!state.cancelRequested && state.cancelReason !== null) {
    problems.push({
      path: "/cancelReason",
      code: "durable.cancel-reason",
      message: "A cancellation reason without a request would hide who asked to stop.",
    });
  }

  const effectKeys = new Set<string>();
  state.effects.forEach((effect, index) => {
    if (effectKeys.has(effect.key)) {
      problems.push({
        path: `/effects/${index}/key`,
        code: "durable.effect-duplicate",
        message: `Effect idempotency key \`${effect.key}\` repeats; one request records one effect.`,
      });
    }
    effectKeys.add(effect.key);
  });

  return problems;
}

/** Checks a receipt against the task, snapshot, and steps it claims. */
function checkReceipt(state: DurableTaskState, receipt: DurableReceipt): readonly TaskProblem[] {
  const problems: TaskProblem[] = [];
  if (receipt.taskId !== state.taskId || receipt.snapshot !== state.snapshot) {
    problems.push({
      path: "/receipt",
      code: "durable.receipt-task",
      message: "The receipt names a different task or input snapshot than this state.",
    });
  }
  const steps = state.steps.map((step) => ({ id: step.id, output: step.output }));
  if (
    receipt.steps.length !== steps.length ||
    receipt.steps.some((step, index) => step.id !== steps[index]?.id || step.output !== steps[index]?.output)
  ) {
    problems.push({
      path: "/receipt/steps",
      code: "durable.receipt-steps",
      message: "The receipt steps do not match the applied steps in order.",
    });
  }
  if (receipt.digest !== durableReceiptDigest(state.taskId, state.snapshot, steps)) {
    problems.push({
      path: "/receipt/digest",
      code: "durable.receipt-digest",
      message: "The receipt digest does not match its task, snapshot, and steps.",
    });
  }
  return problems;
}

/** The state without the checksum field. */
function withoutChecksum(state: DurableTaskState): Omit<DurableTaskState, "checksum"> {
  const { checksum: _checksum, ...rest } = state;
  return rest;
}

/** Turns ajv findings into one stable problem per offending value. */
function schemaProblems(errors: readonly ErrorObject[]): readonly TaskProblem[] {
  const branchPaths = new Set(errors.filter((error) => error.keyword === "anyOf").map((error) => error.instancePath));
  return errors
    .filter(
      (error) =>
        error.keyword === "anyOf" ||
        ![...branchPaths].some((path) =>
          error.instancePath === path ? true : error.instancePath.startsWith(`${path}/`),
        ),
    )
    .map((error) => {
      const missing =
        error.keyword === "required"
          ? `/${String((error.params as { missingProperty?: string }).missingProperty ?? "")}`
          : "";
      const path = `${error.instancePath}${missing}`;
      return {
        path,
        code: "durable.schema",
        message: `Durable task state ${path === "" ? "document" : `\`${path}\``} ${error.message ?? "is invalid"}.`,
      };
    });
}

/** True for a terminal durable status. */
export function durableIsTerminal(status: DurableTaskStatus): boolean {
  return (DURABLE_TERMINAL_STATUSES as readonly string[]).includes(status);
}
