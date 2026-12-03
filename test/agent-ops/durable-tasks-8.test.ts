// acc-029-durable-tasks-8: a version-0 durable state migrates through an explicit versioned conversion, and a failed migration leaves the original file byte-identical.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { sha256 } from "../../src/data/lock.ts";
import { runDurableTask } from "../../src/tasks/durable-run.ts";
import { migrateDurableFile, migrateDurableState } from "../../src/tasks/durable-migrate.ts";
import { durableCheckpointOf, durableStepKey } from "../../src/tasks/durable.ts";
import { registered } from "../tasks-fixture.ts";

const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/tasks/durable.json", import.meta.url), "utf8"),
) as DurableTaskState;

/** A version-0 state with the old field names and no derived keys. */
function v0(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 0,
    taskId: fixture.taskId,
    goal: fixture.goal,
    currentStep: 1,
    snapshot: fixture.snapshot,
    policy: fixture.policy,
    status: "running",
    steps: [{ id: "compile", index: 0, output: fixture.steps[0]!.output }],
    checkpoint: { step: 0, id: "compile", output: fixture.steps[0]!.output },
    receipt: null,
    ...extra,
  };
}

/** A scratch folder removed by the caller. */
function scratch(): string {
  return mkdtempSync(join(tmpdir(), "mizzen-durable-8-"));
}

test("a valid version-0 state migrates to one sealed version-1 state", () => {
  const migrated = migrateDurableState(v0());
  assert.deepEqual(migrated.problems, []);
  assert.equal(migrated.migrated, true);
  assert.ok(migrated.state);
  assert.equal(migrated.state.version, 1);
  assert.equal(migrated.state.step, 1);
  assert.equal(migrated.state.steps[0]?.idempotencyKey, durableStepKey(fixture.taskId, 0, "compile"));
  assert.deepEqual(migrated.state.checkpoint, durableCheckpointOf(migrated.state.steps[0]!));
  assert.equal(migrated.state.lease, null);
  assert.equal(migrated.state.cancelRequested, false);
  assert.equal(migrated.state.cancelReason, null);
  assert.deepEqual(migrated.state.effects, []);
});

test("a migrated state resumes from its checkpoint", async () => {
  const root = scratch();
  try {
    const migrated = migrateDurableState(v0());
    assert.ok(migrated.state);
    const calls: string[] = [];
    const result = await runDurableTask({
      root,
      state: migrated.state,
      plan: [
        { id: "compile", run: () => { calls.push("compile"); return sha256("wrong"); } },
        { id: "verify", run: () => { calls.push("verify"); return sha256("proof"); } },
      ],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.skipped, ["compile"]);
    assert.deepEqual(result.applied, ["verify"]);
    assert.deepEqual(calls, ["verify"]);
    assert.equal(result.state?.status, "done");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a version-1 state is read as-is", () => {
  const migrated = migrateDurableState(fixture);
  assert.deepEqual(migrated.problems, []);
  assert.equal(migrated.migrated, false);
  assert.deepEqual(migrated.state, fixture);
});

test("a broken or unknown version is refused without a partial state", () => {
  assert.equal(migrateDurableState({ ...v0(), version: 9 }).problems[0]?.code, "durable.version");
  assert.equal(migrateDurableState(null).problems[0]?.code, "durable.malformed");
  assert.equal(migrateDurableState(v0({ currentStep: 9 })).state, undefined);
  assert.equal(migrateDurableState(v0({ steps: [null] })).state, undefined);
  assert.equal(migrateDurableState(v0({ steps: [{ index: 0, output: fixture.steps[0]!.output }] })).state, undefined);
  assert.equal(
    migrateDurableState(v0({ checkpoint: { step: "zero", id: "compile", output: fixture.steps[0]!.output } })).state,
    undefined,
  );
  assert.equal(migrateDurableState(v0({ receipt: "not-a-receipt" })).state, undefined);
});

test("a version-0 done receipt is rebuilt from its steps", () => {
  const done = v0({
    status: "done",
    receipt: { steps: [{ id: "compile", output: fixture.steps[0]!.output }], digest: "old" },
  });
  const migrated = migrateDurableState(done);
  assert.deepEqual(migrated.problems, []);
  assert.ok(migrated.state?.receipt);
  assert.notEqual(migrated.state.receipt.digest, "old");
  assert.deepEqual(migrated.state.receipt.steps, [{ id: "compile", output: fixture.steps[0]!.output }]);
});

test("a successful file migration writes the target and leaves the source alone", async () => {
  const folder = scratch();
  try {
    const source = join(folder, "state.json");
    const target = join(folder, "migrated.json");
    writeFileSync(source, `${JSON.stringify(v0(), null, 2)}\n`);

    const result = await migrateDurableFile(source, { target });
    assert.deepEqual(result.problems, []);
    assert.equal(result.written, target);
    assert.ok(result.state);
    assert.deepEqual(JSON.parse(readFileSync(source, "utf8")), v0());
    const written = JSON.parse(readFileSync(target, "utf8")) as DurableTaskState;
    assert.equal(written.version, 1);
    assert.equal(written.steps[0]?.idempotencyKey, durableStepKey(fixture.taskId, 0, "compile"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a failed migration leaves the source byte-identical and writes no target", async () => {
  const folder = scratch();
  try {
    const source = join(folder, "state.json");
    const target = join(folder, "migrated.json");
    const broken = v0({ currentStep: 9 });
    writeFileSync(source, `${JSON.stringify(broken, null, 2)}\n`);
    const before = readFileSync(source);

    const result = await migrateDurableFile(source, { target });
    assert.equal(result.state, undefined);
    assert.equal(result.written, undefined);
    assert.ok(result.problems.length > 0);
    assert.deepEqual(readFileSync(source), before);
    assert.equal(existsSync(target), false);

    writeFileSync(source, "{broken");
    assert.equal((await migrateDurableFile(source, { target })).problems[0]?.code, "durable.json");
    assert.equal((await migrateDurableFile(join(folder, "absent.json"))).problems[0]?.code, "durable.read");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the version-0 fixture task also migrates from a registered task identity", () => {
  const task = registered();
  const migrated = migrateDurableState({
    version: 0,
    taskId: task.id,
    goal: task.goal,
    currentStep: 0,
    snapshot: task.snapshot.id,
    policy: "policy-v1",
    status: "ready",
    steps: [],
    checkpoint: null,
    receipt: null,
  });
  assert.deepEqual(migrated.problems, []);
  assert.equal(migrated.state?.taskId, task.id);
});
