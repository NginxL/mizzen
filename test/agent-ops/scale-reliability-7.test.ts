// acc-029-scale-reliability-7: a fixed seed interrupts checkpoint, lock, and audit writes; surviving files validate and a replay is deterministic.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { faultAt, planFaults } from "../../src/runtime/faults.ts";
import { sealDurableState } from "../../src/tasks/durable.ts";
import {
  durableCheckpointPath,
  durableStatePath,
  readDurableStateFile,
  saveDurableState,
  writeDurableFile,
} from "../../src/tasks/durable-store.ts";
import { readDurableTask } from "../../src/tasks/durable-recovery.ts";

const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/tasks/durable.json", import.meta.url), "utf8"),
) as DurableTaskState;

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "mizzen-scale-7-"));
}

test("one seed always interrupts the same writes, and every target appears in a full cycle", () => {
  const first = planFaults(7, 12);
  assert.deepEqual(planFaults(7, 12), first);
  assert.notDeepEqual(planFaults(8, 12), first);
  assert.deepEqual(first.faults.slice(0, 3).slice().sort(), ["audit", "checkpoint", "lock"]);
  assert.equal(faultAt(first, 0), first.faults[0]);
  assert.equal(faultAt(first, 99), undefined);
  assert.throws(() => planFaults(1.5, 2), RangeError);
  assert.throws(() => planFaults(1, -1), RangeError);
  assert.throws(() => planFaults(1, 2, []), RangeError);
});

test("an interrupted durable state write leaves the previous state readable", async () => {
  const root = scratch();
  try {
    await saveDurableState(root, fixture);
    const plan = planFaults(11, 3);
    const stateWrite = plan.faults[0] === "checkpoint" ? 0 : plan.faults.indexOf("checkpoint");
    assert.ok(stateWrite >= 0);

    const changed = sealDurableState({ ...fixture, goal: "changed by a crash" });
    await assert.rejects(
      saveDurableState(root, changed, {
        beforeRename: (target) => {
          if (target === durableStatePath(root, fixture.taskId) && faultAt(plan, stateWrite) === "checkpoint") {
            throw new Error("interrupted before the rename");
          }
        },
      }),
      /interrupted/,
    );

    const recovered = await readDurableTask(root, fixture.taskId);
    assert.deepEqual(recovered.problems, []);
    assert.deepEqual(recovered.state, fixture, "the previous state survived byte for byte");
    assert.deepEqual(await readDurableTask(root, fixture.taskId), recovered, "the replay is deterministic");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an interrupted checkpoint write leaves the state valid and the old checkpoint readable", async () => {
  const root = scratch();
  try {
    await saveDurableState(root, fixture);
    const plan = planFaults(13, 3);
    const checkpointWrite = plan.faults.indexOf("checkpoint");
    assert.ok(checkpointWrite >= 0);

    await assert.rejects(
      saveDurableState(root, sealDurableState({ ...fixture, goal: "changed by a crash" }), {
        beforeRename: (target) => {
          if (target === durableCheckpointPath(root, fixture.taskId) && faultAt(plan, checkpointWrite) === "checkpoint") {
            throw new Error("interrupted before the rename");
          }
        },
      }),
      /interrupted/,
    );

    const state = await readDurableStateFile(durableStatePath(root, fixture.taskId));
    assert.deepEqual(state.problems, []);
    assert.equal(state.state?.goal, "changed by a crash");
    const checkpoint = await readDurableStateFile(durableCheckpointPath(root, fixture.taskId));
    assert.deepEqual(checkpoint.problems, []);
    assert.deepEqual(checkpoint.state, fixture, "the earlier checkpoint is still available for rollback");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an interrupted lock or audit write keeps the earlier JSON parseable", async () => {
  const root = scratch();
  try {
    const plan = planFaults(17, 3);
    for (const target of ["lock", "audit"] as const) {
      const index = plan.faults.indexOf(target);
      assert.ok(index >= 0);
      const file = join(root, `${target}.json`);
      writeFileSync(file, JSON.stringify({ version: 1, value: "old" }), "utf8");
      await assert.rejects(
        writeDurableFile(file, JSON.stringify({ version: 1, value: "new" }), {
          beforeRename: () => {
            if (faultAt(plan, index) === target) throw new Error(`${target} interrupted`);
          },
        }),
        new RegExp(`${target} interrupted`),
      );
      const surviving = JSON.parse(readFileSync(file, "utf8")) as { version: number; value: string };
      assert.deepEqual(surviving, { version: 1, value: "old" });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
