// acc-029-durable-tasks-1: a versioned state carries goal, step, snapshot, policy, checkpoint, and receipt, and an incomplete state is refused before resume.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import {
  DURABLE_TERMINAL_STATUSES,
  DURABLE_TASK_STATUSES,
  durableCheckpointOf,
  durableIsTerminal,
  durableReceiptDigest,
  durableStepKey,
  parseDurableTaskState,
  sealDurableState,
  startDurableTask,
} from "../../src/tasks/durable.ts";
import { registered } from "../tasks-fixture.ts";

const schema = JSON.parse(
  readFileSync(new URL("../../schema/durable-task-state.schema.json", import.meta.url), "utf8"),
) as object;
const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/tasks/durable.json", import.meta.url), "utf8"),
) as DurableTaskState;

// ajv is CommonJS: its default export is the class at run time, but its types name it.
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

/** A mutable copy of the fixture. */
function clone(): Record<string, any> {
  return structuredClone(fixture) as Record<string, any>;
}

/** Recomputes the checksum after a logical change, so only the intended rule fires. */
function reseal(state: Record<string, any>): DurableTaskState {
  const { checksum: _checksum, ...rest } = state;
  return sealDurableState(rest as Omit<DurableTaskState, "checksum">);
}

/** The problem codes a value produces. */
function codes(value: unknown): string[] {
  const parsed = parseDurableTaskState(value);
  assert.equal(parsed.state, undefined);
  return parsed.problems.map((problem) => problem.code);
}

/** A done state with a receipt that matches its steps. */
function done(): Record<string, any> {
  const state = clone();
  const steps = [{ id: "compile", output: state.steps[0].output }];
  return reseal({
    ...state,
    status: "done",
    receipt: {
      taskId: state.taskId,
      snapshot: state.snapshot,
      steps,
      digest: durableReceiptDigest(state.taskId, state.snapshot, steps),
    },
  });
}

test("the first durable fixture matches the public schema and the public parser", () => {
  assert.equal(validate(fixture), true, JSON.stringify(validate.errors));
  const parsed = parseDurableTaskState(fixture);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.state, fixture);
  assert.equal(parsed.state?.goal, "Update the install guide");
  assert.equal(parsed.state?.step, 1);
  assert.equal(parsed.state?.checkpoint?.id, "compile");
  assert.equal(parsed.state?.receipt, null);
  assert.deepEqual(parsed.state?.steps, [
    {
      id: "compile",
      index: 0,
      idempotencyKey: durableStepKey(fixture.taskId, 0, "compile"),
      output: fixture.steps[0]?.output,
    },
  ]);
  assert.deepEqual(parsed.state?.checkpoint, durableCheckpointOf(fixture.steps[0]!));
});

test("a registered task starts one ready state pinned to its snapshot", () => {
  const task = registered();
  const started = startDurableTask(task, " policy-v1 ");
  assert.deepEqual(started.problems, []);
  assert.ok(started.state);
  assert.equal(started.state.taskId, task.id);
  assert.equal(started.state.snapshot, task.snapshot.id);
  assert.equal(started.state.goal, task.goal);
  assert.equal(started.state.policy, "policy-v1");
  assert.equal(started.state.status, "ready");
  assert.equal(started.state.step, 0);
  assert.deepEqual(started.state.steps, []);
  assert.equal(started.state.checkpoint, null);
  assert.equal(started.state.receipt, null);
  assert.equal(parseDurableTaskState(started.state).problems.length, 0);
  assert.equal(durableIsTerminal("ready"), false);
  assert.equal(durableIsTerminal("done"), true);
  assert.deepEqual(DURABLE_TERMINAL_STATUSES, ["done", "cancelled", "failed"]);
  assert.deepEqual(DURABLE_TASK_STATUSES, ["ready", "running", "done", "cancelled", "failed"]);
});

test("a missing required field is refused by the schema", () => {
  const state = clone();
  delete state.goal;
  assert.ok(codes(state).includes("durable.schema"));
});

test("an incomplete or tampered state is refused before it can resume", () => {
  const noCheckpoint = clone();
  noCheckpoint.checkpoint = null;
  assert.ok(codes(reseal(noCheckpoint)).includes("durable.checkpoint-missing"));

  const badChecksum = clone();
  badChecksum.checksum = "f".repeat(64);
  assert.ok(codes(badChecksum).includes("durable.checksum"));

  const badStep = clone();
  badStep.step = 2;
  assert.ok(codes(reseal(badStep)).includes("durable.step-count"));

  const prematureReceipt = clone();
  prematureReceipt.receipt = {
    taskId: fixture.taskId,
    snapshot: fixture.snapshot,
    steps: [{ id: "compile", output: fixture.steps[0]?.output }],
    digest: "f".repeat(64),
  };
  assert.ok(codes(reseal(prematureReceipt)).includes("durable.receipt-status"));
});

test("cancellation, effects, and the checkpoint must agree with each other", () => {
  const cancelled = clone();
  cancelled.status = "cancelled";
  assert.ok(codes(reseal(cancelled)).includes("durable.cancel-state"));

  const noReason = clone();
  noReason.cancelRequested = true;
  assert.ok(codes(reseal(noReason)).includes("durable.cancel-reason"));

  const strayReason = clone();
  strayReason.cancelReason = "Stopped.";
  assert.ok(codes(reseal(strayReason)).includes("durable.cancel-reason"));

  const duplicateEffect = clone();
  duplicateEffect.effects = [
    { key: "step-1", kind: "edit", ref: "edit-1" },
    { key: "step-1", kind: "proposal", ref: "proposal-1" },
  ];
  assert.ok(codes(reseal(duplicateEffect)).includes("durable.effect-duplicate"));

  const wrongCheckpointStep = clone();
  wrongCheckpointStep.checkpoint.step = 4;
  assert.ok(codes(reseal(wrongCheckpointStep)).includes("durable.checkpoint-step"));

  const wrongOutput = clone();
  wrongOutput.checkpoint.output = "f".repeat(64);
  assert.ok(codes(reseal(wrongOutput)).includes("durable.checkpoint-output"));

  const wrongCheckpointChecksum = clone();
  wrongCheckpointChecksum.checkpoint.checksum = "f".repeat(64);
  assert.ok(codes(reseal(wrongCheckpointChecksum)).includes("durable.checkpoint-checksum"));

  const empty = clone();
  empty.steps = [];
  empty.step = 0;
  empty.checkpoint = durableCheckpointOf(fixture.steps[0]!);
  assert.ok(codes(reseal(empty)).includes("durable.checkpoint-empty"));
});

test("applied steps are ordered, unique, and checked before a receipt is trusted", () => {
  const wrongIndex = clone();
  wrongIndex.steps = [{ ...fixture.steps[0], index: 3 }];
  assert.ok(codes(reseal(wrongIndex)).includes("durable.step-index"));

  const duplicate = clone();
  duplicate.steps = [
    fixture.steps[0],
    { ...fixture.steps[0], index: 1, idempotencyKey: durableStepKey(fixture.taskId, 1, "other") },
  ];
  duplicate.step = 2;
  duplicate.checkpoint = durableCheckpointOf(duplicate.steps[1] as DurableTaskState["steps"][number]);
  assert.ok(codes(reseal(duplicate)).includes("durable.step-duplicate"));

  const missingReceipt = done();
  missingReceipt.receipt = null;
  assert.ok(codes(reseal(missingReceipt)).includes("durable.receipt-missing"));

  const wrongTask = done();
  wrongTask.receipt.taskId = "f".repeat(64);
  assert.ok(codes(reseal(wrongTask)).includes("durable.receipt-task"));

  const wrongSteps = done();
  wrongSteps.receipt.steps = [{ id: "verify", output: fixture.steps[0]?.output }];
  assert.ok(codes(reseal(wrongSteps)).includes("durable.receipt-steps"));

  const wrongDigest = done();
  wrongDigest.receipt.digest = "f".repeat(64);
  assert.ok(codes(reseal(wrongDigest)).includes("durable.receipt-digest"));

  const finished = parseDurableTaskState(done());
  assert.deepEqual(finished.problems, []);
  assert.equal(finished.state?.status, "done");
  assert.equal(finished.state?.receipt?.digest, durableReceiptDigest(fixture.taskId, fixture.snapshot, [{ id: "compile", output: fixture.steps[0]!.output }]));
});
