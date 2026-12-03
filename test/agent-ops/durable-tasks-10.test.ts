// acc-029-durable-tasks-10 and acc-029-durable-tasks: a multi-step durable task survives disconnect, crash, retry, and a corrupt state, and its final outputs and receipt match an uninterrupted run.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { sha256 } from "../../src/data/lock.ts";
import { finishDurableTask } from "../../src/tasks/durable-effects.ts";
import { readDurableTask } from "../../src/tasks/durable-recovery.ts";
import { DurableStepError, type DurableRetryPolicy } from "../../src/tasks/durable-retry.ts";
import { runDurableTask, type DurableStepDefinition } from "../../src/tasks/durable-run.ts";
import { durableStatePath } from "../../src/tasks/durable-store.ts";
import { startDurableTask } from "../../src/tasks/durable.ts";
import { registered } from "../tasks-fixture.ts";

const guard = { owner: "agent-writer", nowMs: 50 };
const retry: DurableRetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 10,
  maxDelayMs: 100,
  retryable: ["network"],
  seed: 11,
};

/** A ready state for the fixture task. */
function ready(): DurableTaskState {
  const started = startDurableTask(registered(), "policy-v1");
  assert.deepEqual(started.problems, []);
  assert.ok(started.state);
  return started.state;
}

/** The four-step plan; failures are opt-in so each run is explicit. */
function plan(
  calls: string[],
  options: { readonly failEdit?: boolean; readonly failVerifyOnce?: boolean } = {},
): DurableStepDefinition[] {
  let verifyAttempts = 0;
  return [
    { id: "analyze", run: () => { calls.push("analyze"); return sha256("analysis"); } },
    {
      id: "edit",
      run: () => {
        calls.push("edit");
        if (options.failEdit === true) throw new DurableStepError("disconnect", "the client disconnected");
        return sha256("edited");
      },
    },
    {
      id: "verify",
      run: () => {
        calls.push("verify");
        verifyAttempts += 1;
        if (options.failVerifyOnce === true && verifyAttempts === 1) {
          throw new DurableStepError("network", "temporary outage");
        }
        return sha256("proof");
      },
    },
    { id: "receipt", run: () => { calls.push("receipt"); return sha256("receipt"); } },
  ];
}

/** A scratch folder removed by the caller. */
function scratch(): string {
  return mkdtempSync(join(tmpdir(), "mizzen-durable-10-"));
}

test("crash, disconnect, retry, and a corrupt state reproduce the uninterrupted receipt", async () => {
  const referenceRoot = scratch();
  const interruptedRoot = scratch();
  const corruptRoot = scratch();
  try {
    const referenceCalls: string[] = [];
    const reference = await runDurableTask({
      root: referenceRoot,
      state: ready(),
      plan: plan(referenceCalls),
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.deepEqual(reference.problems, []);
    assert.deepEqual(referenceCalls, ["analyze", "edit", "verify", "receipt"]);
    assert.equal(reference.state?.status, "done");
    const referenceReceipt = reference.state?.receipt;
    assert.ok(referenceReceipt);
    const referenceOutputs = reference.state?.steps.map((step) => [step.id, step.output]);

    // A disconnect after analyze: the fatal edit leaves the first checkpoint on disk.
    const interruptedCalls: string[] = [];
    const disconnected = await runDurableTask({
      root: interruptedRoot,
      state: ready(),
      plan: plan(interruptedCalls, { failEdit: true }),
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.equal(disconnected.problems[0]?.code, "durable.step-failed");
    assert.deepEqual(disconnected.applied, ["analyze"]);

    const loaded = await readDurableTask(interruptedRoot, ready().taskId);
    assert.deepEqual(loaded.problems, []);
    assert.ok(loaded.state);
    assert.equal(loaded.state.step, 1);

    // A fresh process resumes; verify retries a network failure and no earlier step runs again.
    const resumedCalls: string[] = [];
    const resumed = await runDurableTask({
      root: interruptedRoot,
      state: loaded.state,
      plan: plan(resumedCalls, { failVerifyOnce: true }),
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 10,
      retry,
      sleep: () => {},
    });
    assert.deepEqual(resumed.problems, []);
    assert.deepEqual(resumed.skipped, ["analyze"]);
    assert.deepEqual(resumed.applied, ["edit", "verify", "receipt"]);
    assert.equal(resumedCalls.includes("analyze"), false);
    assert.deepEqual(resumed.state?.receipt, referenceReceipt);
    assert.deepEqual(resumed.state?.steps.map((step) => [step.id, step.output]), referenceOutputs);
    assert.deepEqual(finishDurableTask(resumed.state!, guard), { state: resumed.state, created: false, problems: [] });

    // A corrupt current state suggests the last healthy checkpoint, and resuming it still matches.
    const first = await runDurableTask({
      root: corruptRoot,
      state: ready(),
      plan: plan([], { failEdit: true }),
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.ok(first.state);
    writeFileSync(durableStatePath(corruptRoot, first.state.taskId), "{broken");
    const recovered = await readDurableTask(corruptRoot, first.state.taskId);
    assert.equal(recovered.state, undefined);
    assert.equal(recovered.checkpoint?.step, 1);
    assert.ok(recovered.problems.some((problem) => problem.code === "durable.state-corrupt"));

    const recoveredCalls: string[] = [];
    const fromCheckpoint = await runDurableTask({
      root: corruptRoot,
      state: recovered.checkpoint!,
      plan: plan(recoveredCalls),
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 20,
    });
    assert.deepEqual(fromCheckpoint.problems, []);
    assert.deepEqual(fromCheckpoint.skipped, ["analyze"]);
    assert.deepEqual(fromCheckpointCalls(recoveredCalls), ["edit", "verify", "receipt"]);
    assert.deepEqual(fromCheckpoint.state?.receipt, referenceReceipt);
  } finally {
    rmSync(referenceRoot, { recursive: true, force: true });
    rmSync(interruptedRoot, { recursive: true, force: true });
    rmSync(corruptRoot, { recursive: true, force: true });
  }
});

/** The steps a resumed run executed, in plan order, without counting retry attempts twice. */
function fromCheckpointCalls(calls: readonly string[]): string[] {
  return [...new Set(calls)];
}
