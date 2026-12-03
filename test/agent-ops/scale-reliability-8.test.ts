// acc-029-scale-reliability-8: a migration keeps a recoverable copy of the previous lock, and a retry after a failed step neither loses it nor overwrites it.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { durableBackupPath, migrateDurableFile } from "../../src/tasks/durable-migrate.ts";

const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/tasks/durable.json", import.meta.url), "utf8"),
) as DurableTaskState;

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "mizzen-scale-8-"));
}

/** A version-0 state with the old field names. */
function v0(goal = "migrate me"): Record<string, unknown> {
  return {
    version: 0,
    taskId: fixture.taskId,
    goal,
    currentStep: 1,
    snapshot: fixture.snapshot,
    policy: fixture.policy,
    status: "running",
    steps: [{ id: "compile", index: 0, output: fixture.steps[0]!.output }],
    checkpoint: { step: 0, id: "compile", output: fixture.steps[0]!.output },
    receipt: null,
  };
}

test("a migration writes the old bytes to a backup before replacing the lock", async () => {
  const folder = scratch();
  try {
    const source = join(folder, "state.json");
    const original = `${JSON.stringify(v0(), null, 2)}\n`;
    writeFileSync(source, original);

    const result = await migrateDurableFile(source);
    assert.deepEqual(result.problems, []);
    assert.equal(result.migrated, true);
    assert.equal(result.written, source);
    assert.equal(result.backup, durableBackupPath(source));
    assert.equal(readFileSync(result.backup as string, "utf8"), original);
    assert.equal(JSON.parse(readFileSync(source, "utf8")).version, 1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a repeat attempt keeps the first backup instead of replacing it", async () => {
  const folder = scratch();
  try {
    const source = join(folder, "state.json");
    const first = `${JSON.stringify(v0("first"), null, 2)}\n`;
    writeFileSync(source, first);
    assert.equal((await migrateDurableFile(source)).problems.length, 0);

    writeFileSync(source, `${JSON.stringify(v0("second"), null, 2)}\n`);
    const again = await migrateDurableFile(source);
    assert.deepEqual(again.problems, []);
    assert.equal(readFileSync(durableBackupPath(source), "utf8"), first, "the recoverable copy is still the first original");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a failed intermediate step leaves both the source and the previous lock available", async () => {
  const folder = scratch();
  try {
    const source = join(folder, "state.json");
    const original = `${JSON.stringify(v0(), null, 2)}\n`;
    writeFileSync(source, original);
    const blocker = join(folder, "not-a-folder");
    writeFileSync(blocker, "a file, so its child cannot be a target");

    await assert.rejects(migrateDurableFile(source, { target: join(blocker, "state.json") }));
    assert.equal(readFileSync(source, "utf8"), original, "the source is untouched");
    assert.equal(readFileSync(durableBackupPath(source), "utf8"), original, "the rollback copy is already on disk");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("an explicit backup path is honoured and can be turned off", async () => {
  const folder = scratch();
  try {
    const source = join(folder, "state.json");
    writeFileSync(source, `${JSON.stringify(v0(), null, 2)}\n`);
    const custom = join(folder, "previous.json");
    const result = await migrateDurableFile(source, { target: join(folder, "next.json"), backup: custom });
    assert.equal(result.backup, custom);
    assert.equal(existsSync(custom), true);

    const plain = join(folder, "plain.json");
    writeFileSync(plain, `${JSON.stringify(v0(), null, 2)}\n`);
    const noBackup = await migrateDurableFile(plain, { backup: false });
    assert.equal(noBackup.backup, undefined);
    assert.equal(existsSync(durableBackupPath(plain)), false);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
