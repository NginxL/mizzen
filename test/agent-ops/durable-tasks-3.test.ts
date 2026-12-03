// acc-029-durable-tasks-3: a new process resumes from the last healthy checkpoint after a crash and does not repeat steps that already succeeded.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { sha256 } from "../../src/data/lock.ts";
import { runDurableTask, type DurableStepDefinition } from "../../src/tasks/durable-run.ts";
import { acquireDurableLease } from "../../src/tasks/durable-lease.ts";
import { readDurableStateFile, durableStatePath } from "../../src/tasks/durable-store.ts";
import { sealDurableState, startDurableTask } from "../../src/tasks/durable.ts";
import { registered } from "../tasks-fixture.ts";

/** A ready state for the fixture task. */
function ready(): DurableTaskState {
  const started = startDurableTask(registered(), "policy-v1");
  assert.deepEqual(started.problems, []);
  assert.ok(started.state);
  return started.state;
}

/** A monotonic caller-supplied clock. */
function clock(): () => number {
  let now = 0;
  return () => (now += 10);
}

test("a crashed run resumes from the last checkpoint without repeating applied steps", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-3-"));
  try {
    const calls: string[] = [];
    const plan: DurableStepDefinition[] = [
      { id: "compile", run: () => { calls.push("compile"); return sha256("context"); } },
      { id: "verify", run: () => { calls.push("verify"); throw new Error("connection dropped"); } },
      { id: "receipt", run: () => { calls.push("receipt"); return sha256("receipt"); } },
    ];

    const crashed = await runDurableTask({
      root,
      state: ready(),
      plan,
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: clock(),
    });
    assert.equal(crashed.problems[0]?.code, "durable.step-failed");
    assert.deepEqual(crashed.applied, ["compile"]);
    assert.deepEqual(calls, ["compile", "verify"]);

    const stored = await readDurableStateFile(durableStatePath(root, ready().taskId));
    assert.deepEqual(stored.problems, []);
    assert.equal(stored.state?.step, 1);
    assert.equal(stored.state?.checkpoint?.id, "compile");

    const resumedCalls: string[] = [];
    const resumed = await runDurableTask({
      root,
      state: stored.state!,
      plan: [
        { id: "compile", run: () => { resumedCalls.push("compile"); return sha256("wrong"); } },
        { id: "verify", run: () => { resumedCalls.push("verify"); return sha256("proof"); } },
        { id: "receipt", run: () => { resumedCalls.push("receipt"); return sha256("receipt"); } },
      ],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: clock(),
    });
    assert.deepEqual(resumed.problems, []);
    assert.deepEqual(resumed.skipped, ["compile"]);
    assert.deepEqual(resumed.applied, ["verify", "receipt"]);
    assert.deepEqual(resumedCalls, ["verify", "receipt"]);
    assert.equal(resumed.state?.status, "done");
    assert.deepEqual(resumed.state?.receipt?.steps.map((step) => step.id), ["compile", "verify", "receipt"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a changed plan or an invalid state is refused before any step runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-3-"));
  try {
    const first = await runDurableTask({
      root,
      state: ready(),
      plan: [{ id: "compile", run: () => sha256("context") }],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: clock(),
    });
    assert.deepEqual(first.problems, []);
    const state = first.state!;
    assert.equal(state.step, 1);

    let ran = false;
    const mismatch = await runDurableTask({
      root,
      state,
      plan: [
        { id: "other", run: () => { ran = true; return sha256("x"); } },
        { id: "verify", run: () => { ran = true; return sha256("y"); } },
      ],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: clock(),
    });
    assert.equal(mismatch.problems[0]?.code, "durable.plan-mismatch");
    assert.equal(ran, false);

    const duplicate = await runDurableTask({
      root,
      state: ready(),
      plan: [
        { id: "compile", run: () => sha256("a") },
        { id: "compile", run: () => sha256("b") },
      ],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: clock(),
    });
    assert.equal(duplicate.problems[0]?.code, "durable.plan-duplicate");

    const empty = await runDurableTask({
      root,
      state: ready(),
      plan: [{ id: " ", run: () => sha256("a") }],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: clock(),
    });
    assert.equal(empty.problems[0]?.code, "durable.plan-step");

    const corrupt = await runDurableTask({
      root,
      state: { ...ready(), checksum: "f".repeat(64) },
      plan: [{ id: "compile", run: () => sha256("a") }],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: clock(),
    });
    assert.equal(corrupt.problems[0]?.code, "durable.checksum");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a live lease held by another agent stops a second process", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-3-"));
  try {
    const leased = acquireDurableLease(ready(), { owner: "agent-a", nowMs: 0, ttlMs: 60_000 });
    assert.ok(leased.state);
    let ran = false;
    const second = await runDurableTask({
      root,
      state: leased.state,
      plan: [{ id: "compile", run: () => { ran = true; return sha256("context"); } }],
      owner: "agent-b",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.equal(second.problems[0]?.code, "durable.lease-held");
    assert.equal(ran, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a plan with no remaining steps only finishes and writes the receipt", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-3-"));
  try {
    const result = await runDurableTask({
      root,
      state: ready(),
      plan: [],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: clock(),
    });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.applied, []);
    assert.equal(result.state?.status, "done");
    assert.deepEqual(result.state?.receipt?.steps, []);
    const stored = await readDurableStateFile(durableStatePath(root, ready().taskId));
    assert.equal(stored.state?.status, "done");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lease that expires mid-step stops the commit", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-3-"));
  try {
    const times = [0, 100];
    let index = 0;
    const result = await runDurableTask({
      root,
      state: ready(),
      plan: [{ id: "compile", run: () => sha256("context") }],
      owner: "agent-writer",
      leaseTtlMs: 10,
      nowMs: () => times[index++] ?? 100,
    });
    assert.equal(result.problems[0]?.code, "durable.lease-expired");
    assert.deepEqual(result.applied, []);
    assert.equal(result.state?.step, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an unwritable root reports the lease write failure", async () => {
  const folder = mkdtempSync(join(tmpdir(), "mizzen-durable-3-"));
  try {
    const root = join(folder, "not-a-folder");
    writeFileSync(root, "occupied");
    const result = await runDurableTask({
      root,
      state: ready(),
      plan: [{ id: "compile", run: () => sha256("context") }],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.equal(result.problems[0]?.code, "durable.write");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a failed task refuses to finish, and an empty cancel reason fails the schema", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-3-"));
  try {
    const failed = sealDurableState({ ...ready(), status: "failed" });
    const refused = await runDurableTask({
      root,
      state: failed,
      plan: [],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.equal(refused.state, undefined);
    assert.equal(refused.problems[0]?.code, "durable.terminal");

    const unnamed = sealDurableState({
      ...ready(),
      cancelRequested: true,
      cancelReason: "",
    });
    const unreasoned = await runDurableTask({
      root,
      state: unnamed,
      plan: [],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 2,
    });
    assert.equal(unreasoned.cancelled, false);
    assert.equal(unreasoned.state, undefined);
    assert.equal(unreasoned.problems[0]?.code, "durable.schema");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
