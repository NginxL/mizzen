// acc-029-durable-tasks-6: cancellation prevents the next checkpoint, records the terminal cancelled status, and leaves completed steps and the last checkpoint verifiable.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { sha256 } from "../../src/data/lock.ts";
import { cancelDurableTask, requestDurableCancel } from "../../src/tasks/durable-cancel.ts";
import { acquireDurableLease } from "../../src/tasks/durable-lease.ts";
import { runDurableTask } from "../../src/tasks/durable-run.ts";
import { durableStatePath, readDurableStateFile, saveDurableState } from "../../src/tasks/durable-store.ts";
import { parseDurableTaskState, startDurableTask } from "../../src/tasks/durable.ts";
import { registered } from "../tasks-fixture.ts";

/** A ready state whose owner holds a live lease. */
function leased(): DurableTaskState {
  const started = startDurableTask(registered(), "policy-v1");
  assert.ok(started.state);
  const acquired = acquireDurableLease(started.state, { owner: "agent-writer", nowMs: 0, ttlMs: 60_000 });
  assert.deepEqual(acquired.problems, []);
  assert.ok(acquired.state);
  return acquired.state;
}

test("a request before the run cancels it without applying a step", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-6-"));
  try {
    const requested = requestDurableCancel(leased(), "The human withdrew the request.");
    assert.deepEqual(requested.problems, []);
    assert.ok(requested.state);
    assert.equal(requested.state.cancelRequested, true);
    assert.equal(requested.state.status, "running");
    await saveDurableState(root, requested.state);

    let ran = false;
    const result = await runDurableTask({
      root,
      state: requested.state,
      plan: [{ id: "compile", run: () => { ran = true; return sha256("context"); } }],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.equal(ran, false);
    assert.equal(result.cancelled, true);
    assert.deepEqual(result.applied, []);
    assert.equal(result.state?.status, "cancelled");
    assert.equal(result.state?.cancelReason, "The human withdrew the request.");
    assert.equal(result.state?.step, 0);
    assert.equal(result.state?.checkpoint, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a request during a step stops the next checkpoint and keeps the completed step", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-6-"));
  try {
    let ranVerify = false;
    const result = await runDurableTask({
      root,
      state: leased(),
      plan: [
        {
          id: "compile",
          run: async (state) => {
            const requested = requestDurableCancel(state, "The client disconnected.");
            assert.ok(requested.state);
            await saveDurableState(root, requested.state);
            return sha256("context");
          },
        },
        { id: "verify", run: () => { ranVerify = true; return sha256("proof"); } },
      ],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 10,
    });

    assert.equal(ranVerify, false);
    assert.equal(result.cancelled, true);
    assert.deepEqual(result.applied, ["compile"]);
    assert.equal(result.state?.status, "cancelled");
    assert.equal(result.state?.step, 1);
    assert.equal(result.state?.checkpoint?.id, "compile");
    assert.equal(result.state?.checkpoint?.output, sha256("context"));
    assert.equal(result.state?.steps.length, 1);

    const stored = await readDurableStateFile(durableStatePath(root, result.state!.taskId));
    assert.deepEqual(stored.problems, []);
    assert.equal(stored.state?.status, "cancelled");
    assert.equal(stored.state?.checkpoint?.id, "compile");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cancel is idempotent and refuses an empty reason or a finished task", async () => {
  const state = leased();
  const first = cancelDurableTask(state, "Stopped by policy.");
  assert.deepEqual(first.problems, []);
  assert.ok(first.state);
  assert.equal(first.state.status, "cancelled");
  assert.equal(first.state.cancelRequested, true);
  assert.deepEqual(cancelDurableTask(first.state, "Again.").state, first.state);
  assert.equal(requestDurableCancel(first.state, "Again.").state, first.state);
  assert.equal(cancelDurableTask(state, " ").problems[0]?.code, "durable.cancel-reason");
  assert.equal(requestDurableCancel(state, " ").problems[0]?.code, "durable.cancel-reason");

  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-6-"));
  try {
    const done = await runDurableTask({
      root,
      state,
      plan: [],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.ok(done.state);
    assert.equal(cancelDurableTask(done.state, "Too late.").problems[0]?.code, "durable.terminal");
    assert.equal(requestDurableCancel(done.state, "Too late.").problems[0]?.code, "durable.terminal");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a cancelled state stays parseable and keeps its completed steps", () => {
  const requested = requestDurableCancel(leased(), "Stop after the current step.");
  assert.ok(requested.state);
  const cancelled = cancelDurableTask(requested.state, "Stop after the current step.");
  assert.ok(cancelled.state);
  assert.deepEqual(parseDurableTaskState(cancelled.state).problems, []);
  assert.equal(cancelled.state.status, "cancelled");
  assert.equal(cancelled.state.cancelReason, "Stop after the current step.");
});
