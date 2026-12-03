// acc-029-durable-tasks-9: checksum and schema corruption are detected explicitly, the last healthy checkpoint is suggested, and a corrupt task is never reported as successful.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { sha256 } from "../../src/data/lock.ts";
import { acquireDurableLease } from "../../src/tasks/durable-lease.ts";
import { readDurableTask } from "../../src/tasks/durable-recovery.ts";
import { runDurableTask } from "../../src/tasks/durable-run.ts";
import {
  commitDurableStep,
  durableCheckpointPath,
  durableStatePath,
} from "../../src/tasks/durable-store.ts";
import { sealDurableState, startDurableTask } from "../../src/tasks/durable.ts";
import { registered } from "../tasks-fixture.ts";

const guard = { owner: "agent-writer", nowMs: 10 };

/** A scratch folder with two applied steps and a healthy checkpoint. */
async function applied(): Promise<{ readonly root: string; readonly state: DurableTaskState }> {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-9-"));
  const started = startDurableTask(registered(), "policy-v1");
  assert.ok(started.state);
  const leased = acquireDurableLease(started.state, { owner: "agent-writer", nowMs: 0, ttlMs: 60_000 });
  assert.ok(leased.state);
  const first = await commitDurableStep(root, leased.state, { id: "compile", output: sha256("context") }, guard);
  assert.ok(first.state);
  const second = await commitDurableStep(root, first.state, { id: "verify", output: sha256("proof") }, guard);
  assert.ok(second.state);
  return { root, state: second.state };
}

test("a healthy state is returned without a recovery suggestion", async () => {
  const { root, state } = await applied();
  try {
    const read = await readDurableTask(root, state.taskId);
    assert.deepEqual(read.problems, []);
    assert.deepEqual(read.state, state);
    assert.equal(read.checkpoint, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a corrupt state fails explicitly and suggests the last healthy checkpoint", async () => {
  const { root, state } = await applied();
  try {
    writeFileSync(durableStatePath(root, state.taskId), "{broken");
    const read = await readDurableTask(root, state.taskId);
    assert.equal(read.state, undefined);
    assert.equal(read.checkpoint?.step, 2);
    assert.equal(read.checkpoint?.checkpoint?.id, "verify");
    assert.ok(read.problems.some((problem) => problem.code === "durable.json"));
    assert.ok(read.problems.some((problem) => problem.code === "durable.state-corrupt"));
    assert.match(
      read.problems.find((problem) => problem.code === "durable.state-corrupt")?.message ?? "",
      /last healthy checkpoint is step 2 `verify`/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a schema failure with a matching checksum is still corruption", async () => {
  const { root, state } = await applied();
  try {
    const { effects: _effects, ...withoutEffects } = state;
    const broken = sealDurableState(withoutEffects as unknown as Omit<DurableTaskState, "checksum">);
    writeFileSync(durableStatePath(root, state.taskId), `${JSON.stringify(broken, null, 2)}\n`);
    const read = await readDurableTask(root, state.taskId);
    assert.equal(read.state, undefined);
    assert.ok(read.problems.some((problem) => problem.code === "durable.schema"));
    assert.ok(read.problems.some((problem) => problem.code === "durable.state-corrupt"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a corrupt checkpoint copies its failure and suggests nothing healthy", async () => {
  const { root, state } = await applied();
  try {
    writeFileSync(durableStatePath(root, state.taskId), "{broken");
    writeFileSync(durableCheckpointPath(root, state.taskId), "{also-broken");
    const read = await readDurableTask(root, state.taskId);
    assert.equal(read.state, undefined);
    assert.equal(read.checkpoint, undefined);
    assert.ok(read.problems.some((problem) => problem.code === "durable.checkpoint-corrupt"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing task reports both reads and never a successful state", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-9-"));
  try {
    const read = await readDurableTask(root, "f".repeat(64));
    assert.equal(read.state, undefined);
    assert.equal(read.checkpoint, undefined);
    assert.ok(read.problems.length >= 2);
    assert.ok(read.problems.every((problem) => problem.code === "durable.read" || problem.code === "durable.checkpoint-corrupt"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("running a corrupt state refuses before applying any step", async () => {
  const { root, state } = await applied();
  try {
    let ran = false;
    const result = await runDurableTask({
      root,
      state: { ...state, checksum: "f".repeat(64) },
      plan: [{ id: "compile", run: () => { ran = true; return sha256("x"); } }],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.equal(ran, false);
    assert.equal(result.state, undefined);
    assert.ok(result.problems.some((problem) => problem.code === "durable.checksum"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
