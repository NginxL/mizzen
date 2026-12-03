// acc-029-durable-tasks-2: every successful step writes its checkpoint and output digest atomically, and an interrupted write keeps the previous checkpoint valid.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { sha256 } from "../../src/data/lock.ts";
import {
  durableCheckpointPath,
  durableStatePath,
  commitDurableStep,
  readDurableStateFile,
  recordDurableStep,
  saveDurableState,
} from "../../src/tasks/durable-store.ts";
import { durableReceiptDigest, sealDurableState, startDurableTask } from "../../src/tasks/durable.ts";
import { registered } from "../tasks-fixture.ts";

/** A fresh scratch folder removed by the caller. */
function scratch(): string {
  return mkdtempSync(join(tmpdir(), "mizzen-durable-2-"));
}

/** A ready state for the fixture task. */
function ready(): DurableTaskState {
  const started = startDurableTask(registered(), "policy-v1");
  assert.deepEqual(started.problems, []);
  assert.ok(started.state);
  return started.state;
}

test("a successful step saves its state, checkpoint, and output digest", async () => {
  const root = scratch();
  try {
    const first = await commitDurableStep(root, ready(), { id: "compile", output: sha256("context") });
    assert.deepEqual(first.problems, []);
    assert.ok(first.state);
    assert.equal(first.state.status, "running");
    assert.equal(first.state.step, 1);
    assert.equal(first.state.steps[0]?.id, "compile");
    assert.equal(first.state.checkpoint?.step, 0);
    assert.equal(first.state.checkpoint?.output, sha256("context"));
    assert.deepEqual(first.written, [durableStatePath(root, first.state.taskId), durableCheckpointPath(root, first.state.taskId)]);

    const stored = await readDurableStateFile(durableStatePath(root, first.state.taskId));
    const checkpoint = await readDurableStateFile(durableCheckpointPath(root, first.state.taskId));
    assert.deepEqual(stored.problems, []);
    assert.deepEqual(checkpoint.problems, []);
    assert.deepEqual(stored.state, first.state);
    assert.deepEqual(checkpoint.state, first.state);

    const second = await commitDurableStep(root, first.state, { id: "verify", output: sha256("proof") });
    assert.deepEqual(second.problems, []);
    assert.equal(second.state?.step, 2);
    assert.equal(second.state?.checkpoint?.id, "verify");
    assert.equal(second.state?.checkpoint?.output, sha256("proof"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an interrupted write keeps the last valid checkpoint", async () => {
  const root = scratch();
  try {
    const first = await commitDurableStep(root, ready(), { id: "compile", output: sha256("context") });
    assert.ok(first.state);
    const statePath = durableStatePath(root, first.state.taskId);
    const checkpointPath = durableCheckpointPath(root, first.state.taskId);
    const stateBefore = readFileSync(statePath);
    const checkpointBefore = readFileSync(checkpointPath);

    const recorded = recordDurableStep(first.state, { id: "verify", output: sha256("proof") });
    assert.ok(recorded.state);

    await assert.rejects(
      saveDurableState(root, recorded.state, {
        beforeRename: (target) => {
          if (target === statePath) throw new Error("process stopped before state rename");
        },
      }),
      /process stopped before state rename/,
    );
    assert.deepEqual(readFileSync(statePath), stateBefore);
    assert.deepEqual(readFileSync(checkpointPath), checkpointBefore);

    await assert.rejects(
      saveDurableState(root, recorded.state, {
        beforeRename: (target) => {
          if (target === checkpointPath) throw new Error("process stopped before checkpoint rename");
        },
      }),
      /process stopped before checkpoint rename/,
    );
    assert.notDeepEqual(readFileSync(statePath), stateBefore);
    assert.deepEqual(readFileSync(checkpointPath), checkpointBefore);
    const keptCheckpoint = await readDurableStateFile(checkpointPath);
    assert.deepEqual(keptCheckpoint.problems, []);
    assert.equal(keptCheckpoint.state?.checkpoint?.id, "compile");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a repeated or malformed step is refused without a write", () => {
  const state = ready();
  const first = recordDurableStep(state, { id: "compile", output: sha256("context") });
  assert.deepEqual(first.problems, []);
  assert.ok(first.state);

  assert.equal(recordDurableStep(first.state, { id: "compile", output: sha256("again") }).problems[0]?.code, "durable.step-duplicate");
  assert.equal(recordDurableStep(state, { id: " ", output: sha256("context") }).problems[0]?.code, "durable.step-id");
  assert.equal(recordDurableStep(state, { id: "compile", output: "not-a-hash" }).problems[0]?.code, "durable.step-output");
});

test("a terminal task records no new step", () => {
  const started = recordDurableStep(ready(), { id: "compile", output: sha256("context") });
  assert.ok(started.state);
  const steps = started.state.steps.map((step) => ({ id: step.id, output: step.output }));
  const done = sealDurableState({
    ...started.state,
    status: "done",
    receipt: {
      taskId: started.state.taskId,
      snapshot: started.state.snapshot,
      steps,
      digest: durableReceiptDigest(started.state.taskId, started.state.snapshot, steps),
    },
  });
  assert.equal(recordDurableStep(done, { id: "verify", output: sha256("proof") }).problems[0]?.code, "durable.terminal");
});

test("an unreadable state is named instead of guessed", async () => {
  const root = scratch();
  try {
    const missing = await readDurableStateFile(join(root, "missing.json"));
    assert.equal(missing.problems[0]?.code, "durable.read");

    const broken = join(root, "broken.json");
    writeFileSync(broken, "{not json");
    assert.equal((await readDurableStateFile(broken)).problems[0]?.code, "durable.json");

    await assert.rejects(saveDurableState(root, { ...ready(), checksum: "f".repeat(64) }), /checksum/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
