// acc-029-durable-tasks-4: only the owner of a live lease may advance a durable task; an expired or competing lease cannot overwrite another owner's checkpoint.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { sha256 } from "../../src/data/lock.ts";
import {
  commitDurableStep,
  durableCheckpointPath,
  readDurableStateFile,
} from "../../src/tasks/durable-store.ts";
import {
  acquireDurableLease,
  durableLeaseIsLive,
  durableLeaseProblems,
  renewDurableLease,
} from "../../src/tasks/durable-lease.ts";
import { recordDurableStep } from "../../src/tasks/durable-store.ts";
import { startDurableTask } from "../../src/tasks/durable.ts";
import { cancelDurableTask } from "../../src/tasks/durable-cancel.ts";
import { registered } from "../tasks-fixture.ts";

/** A ready state for the fixture task. */
function ready(): DurableTaskState {
  const started = startDurableTask(registered(), "policy-v1");
  assert.deepEqual(started.problems, []);
  assert.ok(started.state);
  return started.state;
}

/** Acquires a lease that must succeed. */
function acquire(state: DurableTaskState, owner: string, nowMs: number, ttlMs = 100): DurableTaskState {
  const result = acquireDurableLease(state, { owner, nowMs, ttlMs });
  assert.deepEqual(result.problems, []);
  assert.ok(result.state);
  return result.state;
}

test("a live owned lease is required to advance the task", () => {
  const state = ready();
  assert.equal(recordDurableStep(state, { id: "compile", output: sha256("a") }, { owner: "a", nowMs: 0 }).problems[0]?.code, "durable.lease-required");

  const leased = acquire(state, "agent-a", 0);
  assert.equal(leased.lease?.generation, 0);
  assert.equal(leased.status, "running");
  assert.equal(durableLeaseIsLive(leased, 99), true);
  assert.equal(durableLeaseIsLive(leased, 100), false);
  assert.deepEqual(durableLeaseProblems(leased, { owner: "agent-a", nowMs: 50 }), []);

  const applied = recordDurableStep(leased, { id: "compile", output: sha256("a") }, { owner: "agent-a", nowMs: 50 });
  assert.deepEqual(applied.problems, []);
  assert.equal(applied.state?.step, 1);

  assert.equal(
    recordDurableStep(leased, { id: "verify", output: sha256("b") }, { owner: "agent-b", nowMs: 50 }).problems[0]?.code,
    "durable.lease-owner",
  );
  assert.equal(
    recordDurableStep(leased, { id: "verify", output: sha256("b") }, { owner: "agent-a", nowMs: 100 }).problems[0]?.code,
    "durable.lease-expired",
  );
});

test("an expired lease is taken over with the next generation and the old owner cannot write again", () => {
  const held = acquire(ready(), "agent-a", 0);
  const competing = acquireDurableLease(held, { owner: "agent-b", nowMs: 50, ttlMs: 100 });
  assert.equal(competing.problems[0]?.code, "durable.lease-held");

  const next = acquire(held, "agent-b", 100);
  assert.equal(next.lease?.owner, "agent-b");
  assert.equal(next.lease?.generation, 1);
  assert.equal(next.lease?.expiresAt, 200);

  assert.equal(
    recordDurableStep(next, { id: "compile", output: sha256("b") }, { owner: "agent-a", nowMs: 120 }).problems[0]?.code,
    "durable.lease-owner",
  );
  const written = recordDurableStep(next, { id: "compile", output: sha256("b") }, { owner: "agent-b", nowMs: 120 });
  assert.deepEqual(written.problems, []);
  assert.equal(written.state?.checkpoint?.output, sha256("b"));
});

test("a renewal needs the current live owner and a valid time", () => {
  const state = ready();
  assert.equal(renewDurableLease(state, { owner: "agent-a", nowMs: 0, ttlMs: 100 }).problems[0]?.code, "durable.lease-missing");

  const leased = acquire(state, "agent-a", 0);
  assert.equal(renewDurableLease(leased, { owner: "agent-b", nowMs: 10, ttlMs: 100 }).problems[0]?.code, "durable.lease-owner");
  assert.equal(renewDurableLease(leased, { owner: "agent-a", nowMs: 100, ttlMs: 100 }).problems[0]?.code, "durable.lease-expired");

  const renewed = renewDurableLease(leased, { owner: "agent-a", nowMs: 50, ttlMs: 100 });
  assert.deepEqual(renewed.problems, []);
  assert.equal(renewed.state?.lease?.expiresAt, 150);
  assert.equal(renewed.state?.lease?.generation, 0);
});

test("invalid lease inputs and a terminal task are refused", () => {
  const state = ready();
  assert.equal(acquireDurableLease(state, { owner: " ", nowMs: 0, ttlMs: 100 }).problems[0]?.code, "durable.lease-owner");
  assert.equal(acquireDurableLease(state, { owner: "a", nowMs: -1, ttlMs: 100 }).problems[0]?.code, "durable.lease-time");
  assert.equal(acquireDurableLease(state, { owner: "a", nowMs: 0, ttlMs: 0 }).problems[0]?.code, "durable.lease-ttl");
  assert.equal(durableLeaseProblems(state, { owner: " ", nowMs: 0 })[0]?.code, "durable.lease-owner");
  assert.equal(durableLeaseProblems(state, { owner: "a", nowMs: -1 })[0]?.code, "durable.lease-time");

  const done = { ...acquire(state, "agent-a", 0), status: "done" as const };
  // A done state here has no receipt, so acquisition is refused as a terminal task before a write.
  assert.equal(acquireDurableLease(done, { owner: "agent-b", nowMs: 10, ttlMs: 100 }).problems[0]?.code, "durable.terminal");
});

test("a competing owner cannot overwrite the checkpoint on disk", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-4-"));
  try {
    const first = await commitDurableStep(
      root,
      acquire(ready(), "agent-a", 0),
      { id: "compile", output: sha256("a") },
      { owner: "agent-a", nowMs: 10 },
    );
    assert.deepEqual(first.problems, []);
    assert.ok(first.state);

    const stolen = await commitDurableStep(
      root,
      first.state,
      { id: "verify", output: sha256("stolen") },
      { owner: "agent-b", nowMs: 20 },
    );
    assert.equal(stolen.problems[0]?.code, "durable.lease-owner");
    assert.equal(stolen.state, undefined);

    const checkpoint = await readDurableStateFile(durableCheckpointPath(root, first.state.taskId));
    assert.equal(checkpoint.state?.checkpoint?.id, "compile");
    assert.equal(checkpoint.state?.checkpoint?.output, sha256("a"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a terminal task reports that it holds no lease", () => {
  const leased = acquire(ready(), "agent-a", 0, 1_000);
  const cancelled = cancelDurableTask(leased, "Stopped by policy.");
  assert.ok(cancelled.state);
  assert.equal(
    renewDurableLease(cancelled.state, { owner: "agent-a", nowMs: 1, ttlMs: 1_000 }).problems[0]?.code,
    "durable.terminal",
  );
});
