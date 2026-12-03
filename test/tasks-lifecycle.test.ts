import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TaskDocument, TaskStatus } from "../src/contracts/index.ts";
import {
  canTransition,
  replayTask,
  TASK_TERMINAL_STATUSES,
  TASK_TRANSITIONS,
  transitionTask,
} from "../src/tasks/lifecycle.ts";
import { parseDurableTaskState, startDurableTask } from "../src/tasks/durable.ts";
import { commitDurableStep, durableStatePath, recordDurableStep } from "../src/tasks/durable-store.ts";
import { acquireDurableLease } from "../src/tasks/durable-lease.ts";
import { finishDurableTask } from "../src/tasks/durable-effects.ts";
import { runDurableTask } from "../src/tasks/durable-run.ts";
import { cancelDurableTask } from "../src/tasks/durable-cancel.ts";
import { retryDecision } from "../src/tasks/durable-retry.ts";
import { migrateDurableState } from "../src/tasks/durable-migrate.ts";
import { readDurableTask } from "../src/tasks/durable-recovery.ts";
import { registered } from "./tasks-fixture.ts";

/** Moves a task that must allow the move, and returns it. */
function moved(task: TaskDocument, to: TaskStatus, result?: string): TaskDocument {
  const outcome = transitionTask(task, {
    to,
    reason: `Moved to ${to}.`,
    ...(result === undefined ? {} : { result }),
  });
  assert.deepEqual(outcome.problems, [], `moving to ${to} should be allowed`);
  assert.ok(outcome.task);
  return outcome.task;
}

test("the eight working states have the documented allowed transitions", () => {
  assert.deepEqual(TASK_TRANSITIONS.draft, ["ready", "canceled", "expired"]);
  assert.deepEqual(TASK_TRANSITIONS.ready, ["running", "waiting", "blocked", "canceled", "expired"]);
  assert.deepEqual(TASK_TRANSITIONS.waiting, ["ready", "running", "blocked", "canceled", "expired"]);
  assert.deepEqual(TASK_TRANSITIONS.running, ["verify", "waiting", "blocked", "failed", "canceled", "expired"]);
  assert.deepEqual(TASK_TRANSITIONS.blocked, ["ready", "running", "waiting", "failed", "canceled", "expired"]);
  assert.deepEqual(TASK_TRANSITIONS.verify, ["done", "running", "failed", "canceled", "expired"]);
  for (const state of TASK_TERMINAL_STATUSES) {
    assert.deepEqual(TASK_TRANSITIONS[state], []);
    assert.equal(canTransition(state, "running"), false);
  }
});

test("a task moves from draft to verify and then to done, recording every event", () => {
  const task = registered();
  const ready = moved(task, "ready");
  const running = moved(ready, "running");
  const verify = moved(running, "verify", "proof-1");
  const done = moved(verify, "done", "proof-1");

  assert.equal(done.state, "done");
  assert.deepEqual(done.events.map((event) => [event.sequence, event.from, event.to]), [
    [0, null, "draft"],
    [1, "draft", "ready"],
    [2, "ready", "running"],
    [3, "running", "verify"],
    [4, "verify", "done"],
  ]);
  for (const event of done.events) {
    assert.equal(event.taskId, done.id);
    assert.equal(event.snapshot, task.snapshot.id);
    assert.notEqual(event.reason, "");
  }
  assert.equal(done.events[3]?.result, "proof-1");
  assert.equal(done.events[4]?.result, "proof-1");
  assert.equal(done.events[1]?.result, null);
  assert.equal(task.state, "draft", "the input document is not mutated");
});

test("verify and done require a result reference", () => {
  const running = moved(moved(registered(), "ready"), "running");
  const verify = transitionTask(running, { to: "verify", reason: "Checks passed." });
  assert.equal(verify.task, undefined);
  assert.equal(verify.problems[0]?.path, "/result");
  assert.equal(verify.problems[0]?.code, "task.result-required");

  const verifying = moved(running, "verify", "proof-1");
  const done = transitionTask(verifying, { to: "done", reason: "Checks passed." });
  assert.equal(done.task, undefined);
  assert.equal(done.problems[0]?.code, "task.result-required");
});

test("an illegal transition is rejected with the allowed states and changes nothing", () => {
  const task = registered();
  const illegal = transitionTask(task, { to: "done", reason: "Skip the work." });

  assert.equal(illegal.task, undefined);
  const [problem] = illegal.problems;
  assert.ok(problem);
  assert.equal(problem.path, "/state");
  assert.equal(problem.code, "task.transition");
  assert.match(problem.message, /from `draft` to `done`/);
  assert.match(problem.message, /`ready`/);
  assert.deepEqual(task.events, [task.events[0]]);
  assert.equal(task.state, "draft");
});

test("a terminal task cannot move anywhere", () => {
  const failed = moved(moved(moved(moved(registered(), "ready"), "running"), "blocked"), "failed");
  const move = transitionTask(failed, { to: "ready", reason: "Retry." });
  assert.equal(move.task, undefined);
  assert.match(move.problems[0]?.message ?? "", /terminal state/);
});

test("an empty reason or result is refused", () => {
  const task = registered();
  const noReason = transitionTask(task, { to: "ready", reason: "  " });
  assert.equal(noReason.problems[0]?.code, "task.reason-empty");

  const emptyResult = transitionTask(moved(task, "ready"), {
    to: "running",
    reason: "Start.",
    result: " ",
  });
  assert.equal(emptyResult.problems[0]?.code, "task.result-empty");
});

test("valid events replay to the same final state in the same order", () => {
  const done = moved(moved(moved(moved(registered(), "ready"), "running"), "verify", "proof-1"), "done", "proof-1");
  const first = replayTask(done.id, done.events);
  const second = replayTask(done.id, done.events);

  assert.deepEqual(first.problems, []);
  assert.equal(first.state, "done");
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test("replay rejects a wrong task, a gap, a wrong snapshot, and an illegal move", () => {
  const done = moved(moved(moved(moved(registered(), "ready"), "running"), "verify", "proof-1"), "done", "proof-1");

  assert.equal(replayTask("0".repeat(64), done.events).problems[0]?.code, "task.event-task");

  const gap = done.events.map((event) => ({ ...event }));
  const third = gap[3];
  assert.ok(third);
  gap[3] = { ...third, sequence: 9 };
  assert.equal(replayTask(done.id, gap).problems[0]?.code, "task.event-sequence");

  const wrongSnapshot = done.events.map((event) => ({ ...event }));
  const second = wrongSnapshot[1];
  assert.ok(second);
  wrongSnapshot[1] = { ...second, snapshot: "f".repeat(64) };
  assert.equal(replayTask(done.id, wrongSnapshot).problems[0]?.code, "task.event-snapshot");

  const illegal = done.events.map((event) => ({ ...event }));
  const fifth = illegal[4];
  assert.ok(fifth);
  illegal[4] = { ...fifth, from: "draft", to: "done" };
  assert.equal(replayTask(done.id, illegal).problems[0]?.code, "task.event-from");
});

test("replay rejects an empty event list and a registration that starts elsewhere", () => {
  assert.equal(replayTask("0".repeat(64), []).problems[0]?.code, "task.event-empty");
  const task = registered();
  const registration = task.events[0];
  assert.ok(registration);
  assert.equal(replayTask(task.id, [{ ...registration, from: "ready" }]).problems[0]?.code, "task.event-from");
  assert.equal(replayTask(task.id, [{ ...registration, to: "ready" }]).problems[0]?.code, "task.event-registration");
});

test("a registered task starts one sealed durable state pinned to its snapshot", () => {
  const task = registered();
  const started = startDurableTask(task, "policy-v1");
  assert.deepEqual(started.problems, []);
  assert.ok(started.state);
  assert.equal(started.state.taskId, task.id);
  assert.equal(started.state.snapshot, task.snapshot.id);
  assert.equal(started.state.step, 0);
  assert.equal(started.state.status, "ready");
  assert.deepEqual(parseDurableTaskState(started.state).problems, []);
});

test("a successful durable step records its checkpoint and output digest", () => {
  const task = registered();
  const started = startDurableTask(task, "policy-v1");
  assert.ok(started.state);
  const leased = acquireDurableLease(started.state, { owner: "agent-writer", nowMs: 0, ttlMs: 60_000 });
  assert.ok(leased.state);
  const step = recordDurableStep(leased.state, { id: "compile", output: "a".repeat(64) }, { owner: "agent-writer", nowMs: 1 });
  assert.deepEqual(step.problems, []);
  assert.equal(step.state?.step, 1);
  assert.equal(step.state?.checkpoint?.id, "compile");
  assert.equal(step.state?.checkpoint?.output, "a".repeat(64));
});

test("a durable task finishes once with a receipt that a retry returns unchanged", () => {
  const task = registered();
  const started = startDurableTask(task, "policy-v1");
  assert.ok(started.state);
  const leased = acquireDurableLease(started.state, { owner: "agent-writer", nowMs: 0, ttlMs: 60_000 });
  assert.ok(leased.state);
  const step = recordDurableStep(leased.state, { id: "compile", output: "a".repeat(64) }, { owner: "agent-writer", nowMs: 1 });
  assert.ok(step.state);
  const done = finishDurableTask(step.state, { owner: "agent-writer", nowMs: 2 });
  assert.deepEqual(done.problems, []);
  assert.equal(done.state?.status, "done");
  assert.ok(done.state?.receipt);
  assert.deepEqual(finishDurableTask(done.state, { owner: "agent-writer", nowMs: 3 }).state, done.state);
});

test("a durable run resumes after a failed step without repeating applied work", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-lifecycle-durable-"));
  try {
    const state = startDurableTask(registered(), "policy-v1");
    assert.ok(state.state);
    const crashed = await runDurableTask({
      root,
      state: state.state,
      plan: [
        { id: "compile", run: () => "a".repeat(64) },
        { id: "verify", run: () => { throw new Error("stopped"); } },
      ],
      owner: "agent",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    assert.equal(crashed.problems[0]?.code, "durable.step-failed");
    assert.ok(crashed.state);
    const resumed = await runDurableTask({
      root,
      state: crashed.state,
      plan: [
        { id: "compile", run: () => "b".repeat(64) },
        { id: "verify", run: () => "c".repeat(64) },
      ],
      owner: "agent",
      leaseTtlMs: 60_000,
      nowMs: () => 2,
    });
    assert.deepEqual(resumed.problems, []);
    assert.deepEqual(resumed.skipped, ["compile"]);
    assert.deepEqual(resumed.applied, ["verify"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a durable cancel keeps completed steps and records one cancelled status", () => {
  const task = registered();
  const started = startDurableTask(task, "policy-v1");
  assert.ok(started.state);
  const leased = acquireDurableLease(started.state, { owner: "agent-writer", nowMs: 0, ttlMs: 60_000 });
  assert.ok(leased.state);
  const step = recordDurableStep(leased.state, { id: "compile", output: "a".repeat(64) }, { owner: "agent-writer", nowMs: 1 });
  assert.ok(step.state);
  const cancelled = cancelDurableTask(step.state, "The human withdrew the request.");
  assert.deepEqual(cancelled.problems, []);
  assert.equal(cancelled.state?.status, "cancelled");
  assert.equal(cancelled.state?.step, 1);
  assert.equal(cancelled.state?.checkpoint?.id, "compile");
  assert.deepEqual(cancelDurableTask(cancelled.state!, "Again.").state, cancelled.state);
});

test("a durable retry schedule depends only on the code, attempt, and explicit seed", () => {
  const policy = { maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 1_000, retryable: ["network"], seed: 7 };
  const first = retryDecision(policy, "network", 1);
  const second = retryDecision(policy, "network", 1);
  assert.deepEqual(first, second);
  assert.equal(first.retry, true);
  assert.ok(first.delayMs >= 50 && first.delayMs <= 100);
  assert.equal(retryDecision(policy, "permission", 1).retry, false);
  assert.equal(retryDecision(policy, "network", 3).retry, false);
});

test("an earlier durable state migrates to the current version without losing its step", () => {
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
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.state?.version, 1);
  assert.equal(migrated.state?.taskId, task.id);
});

test("a corrupt durable state is reported with its last healthy checkpoint", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-lifecycle-corrupt-"));
  try {
    const started = startDurableTask(registered(), "policy-v1");
    assert.ok(started.state);
    const leased = acquireDurableLease(started.state, { owner: "agent", nowMs: 0, ttlMs: 60_000 });
    assert.ok(leased.state);
    const step = await commitDurableStep(root, leased.state, { id: "compile", output: "a".repeat(64) }, { owner: "agent", nowMs: 1 });
    assert.ok(step.state);
    writeFileSync(durableStatePath(root, step.state.taskId), "{broken");
    const read = await readDurableTask(root, step.state.taskId);
    assert.equal(read.state, undefined);
    assert.equal(read.checkpoint?.checkpoint?.id, "compile");
    assert.ok(read.problems.some((problem) => problem.code === "durable.state-corrupt"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a durable recovery produces the same receipt as an uninterrupted run", async () => {
  const referenceRoot = mkdtempSync(join(tmpdir(), "mizzen-lifecycle-reference-"));
  const crashedRoot = mkdtempSync(join(tmpdir(), "mizzen-lifecycle-crashed-"));
  try {
    const reference = await runDurableTask({
      root: referenceRoot,
      state: startDurableTask(registered(), "policy-v1").state!,
      plan: [
        { id: "compile", run: () => "a".repeat(64) },
        { id: "verify", run: () => "b".repeat(64) },
      ],
      owner: "agent",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
    });
    const crashed = await runDurableTask({
      root: crashedRoot,
      state: startDurableTask(registered(), "policy-v1").state!,
      plan: [
        { id: "compile", run: () => "a".repeat(64) },
        { id: "verify", run: () => { throw new Error("crash"); } },
      ],
      owner: "agent",
      leaseTtlMs: 60_000,
      nowMs: () => 2,
    });
    assert.equal(crashed.problems[0]?.code, "durable.step-failed");
    const loaded = await readDurableTask(crashedRoot, crashed.state!.taskId);
    assert.ok(loaded.state);
    const resumed = await runDurableTask({
      root: crashedRoot,
      state: loaded.state,
      plan: [
        { id: "compile", run: () => "wrong".repeat(12) },
        { id: "verify", run: () => "b".repeat(64) },
      ],
      owner: "agent",
      leaseTtlMs: 60_000,
      nowMs: () => 3,
    });
    assert.deepEqual(resumed.problems, []);
    assert.equal(resumed.state?.receipt?.digest, reference.state?.receipt?.digest);
    assert.deepEqual(resumed.state?.receipt?.steps, reference.state?.receipt?.steps);
  } finally {
    rmSync(referenceRoot, { recursive: true, force: true });
    rmSync(crashedRoot, { recursive: true, force: true });
  }
});
