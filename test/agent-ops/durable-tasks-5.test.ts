// acc-029-durable-tasks-5: a repeated step or tool call reuses its stable idempotency key, so retries never duplicate an edit, proposal, or receipt.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { sha256 } from "../../src/data/lock.ts";
import {
  durableEffectKey,
  finishDurableTask,
  recordDurableEffect,
} from "../../src/tasks/durable-effects.ts";
import { acquireDurableLease } from "../../src/tasks/durable-lease.ts";
import { recordDurableStep } from "../../src/tasks/durable-store.ts";
import { durableStepKey, sealDurableState, startDurableTask } from "../../src/tasks/durable.ts";
import { cancelDurableTask } from "../../src/tasks/durable-cancel.ts";
import { registered } from "../tasks-fixture.ts";

const guard = { owner: "agent-writer", nowMs: 10 };

/** A state whose owner holds a live lease and has applied the compile step. */
function applied(): DurableTaskState {
  const started = startDurableTask(registered(), "policy-v1");
  assert.ok(started.state);
  const leased = acquireDurableLease(started.state, { owner: "agent-writer", nowMs: 0, ttlMs: 60_000 });
  assert.ok(leased.state);
  const step = recordDurableStep(leased.state, { id: "compile", output: sha256("context") }, guard);
  assert.deepEqual(step.problems, []);
  assert.ok(step.state);
  return step.state;
}

test("repeating one tool call records one effect and returns the first result", () => {
  const state = applied();
  const input = { step: "compile", call: "edit-1", kind: "edit" as const, ref: "edit-abc" };

  const first = recordDurableEffect(state, input, guard);
  assert.deepEqual(first.problems, []);
  assert.equal(first.applied, true);
  assert.ok(first.state);
  assert.equal(first.state.effects.length, 1);
  assert.equal(first.state.effects[0]?.key, durableEffectKey(state.taskId, "compile", "edit-1"));
  assert.equal(first.state.effects[0]?.ref, "edit-abc");

  const retry = recordDurableEffect(first.state, input, guard);
  assert.deepEqual(retry.problems, []);
  assert.equal(retry.applied, false);
  assert.deepEqual(retry.state, first.state);
  assert.equal(retry.state?.effects.length, 1);

  const secondCall = recordDurableEffect(first.state, { ...input, call: "edit-2", ref: "edit-def" }, guard);
  assert.equal(secondCall.applied, true);
  assert.equal(secondCall.state?.effects.length, 2);
});

test("a reused key with a different effect is a conflict, not a duplicate", () => {
  const state = applied();
  const first = recordDurableEffect(state, { step: "compile", call: "edit-1", kind: "edit", ref: "edit-abc" }, guard);
  assert.ok(first.state);

  const conflict = recordDurableEffect(first.state, { step: "compile", call: "edit-1", kind: "proposal", ref: "proposal-1" }, guard);
  assert.equal(conflict.applied, false);
  assert.equal(conflict.problems[0]?.code, "durable.effect-conflict");
});

test("a malformed or unleased effect is refused before it records anything", () => {
  const state = applied();
  assert.equal(recordDurableEffect(state, { step: " ", call: "c", kind: "edit", ref: "r" }, guard).problems[0]?.code, "durable.effect-step");
  assert.equal(recordDurableEffect(state, { step: "s", call: " ", kind: "edit", ref: "r" }, guard).problems[0]?.code, "durable.effect-call");
  assert.equal(recordDurableEffect(state, { step: "s", call: "c", kind: "edit", ref: " " }, guard).problems[0]?.code, "durable.effect-ref");
  assert.equal(
    recordDurableEffect(state, { step: "s", call: "c", kind: "edit", ref: "r" }, { owner: "agent-writer", nowMs: 60_000 }).problems[0]?.code,
    "durable.lease-expired",
  );
});

test("finishing twice produces one deterministic receipt", () => {
  const state = applied();
  const first = finishDurableTask(state, guard);
  assert.deepEqual(first.problems, []);
  assert.equal(first.created, true);
  assert.ok(first.state);
  assert.equal(first.state.status, "done");
  assert.ok(first.state.receipt);
  assert.equal(first.state.receipt.steps.length, 1);
  assert.equal(first.state.receipt.steps[0]?.id, "compile");

  const retry = finishDurableTask(first.state, guard);
  assert.deepEqual(retry.problems, []);
  assert.equal(retry.created, false);
  assert.deepEqual(retry.state, first.state);
  assert.equal(retry.state?.receipt?.digest, first.state.receipt.digest);

  const after = recordDurableEffect(first.state, { step: "compile", call: "late", kind: "edit", ref: "late" }, guard);
  assert.equal(after.problems[0]?.code, "durable.terminal");
});

test("step and tool-call keys depend only on their stable ids", () => {
  const state = applied();
  assert.equal(durableStepKey(state.taskId, 0, "compile"), state.steps[0]?.idempotencyKey);
  assert.equal(durableStepKey(state.taskId, 0, "compile"), durableStepKey(state.taskId, 0, "compile"));
  assert.notEqual(durableStepKey(state.taskId, 0, "compile"), durableStepKey(state.taskId, 1, "compile"));
  assert.equal(durableEffectKey(state.taskId, "compile", "edit-1"), durableEffectKey(state.taskId, "compile", "edit-1"));
  assert.notEqual(durableEffectKey(state.taskId, "compile", "edit-1"), durableEffectKey(state.taskId, "verify", "edit-1"));
});

test("a cancelled or failed task cannot finish with a receipt", () => {
  const state = applied();
  const cancelled = cancelDurableTask(state, "Stopped.");
  assert.ok(cancelled.state);
  assert.equal(finishDurableTask(cancelled.state, guard).problems[0]?.code, "durable.terminal");
  const failed = sealDurableState({ ...state, status: "failed" });
  assert.equal(finishDurableTask(failed, guard).problems[0]?.code, "durable.terminal");
});
