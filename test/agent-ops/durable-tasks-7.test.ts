// acc-029-durable-tasks-7: retry eligibility and bounded backoff come from stable error codes and an explicit seed, so replay reproduces the delay schedule without a hidden clock or random input.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { DurableTaskState } from "../../src/contracts/durable.ts";
import { sha256 } from "../../src/data/lock.ts";
import { runDurableTask } from "../../src/tasks/durable-run.ts";
import {
  DurableStepError,
  errorCodeOf,
  retryDecision,
  retrySchedule,
  type DurableRetryPolicy,
} from "../../src/tasks/durable-retry.ts";
import { startDurableTask } from "../../src/tasks/durable.ts";
import { registered } from "../tasks-fixture.ts";

const policy: DurableRetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 100,
  maxDelayMs: 1_000,
  retryable: ["network", "rate-limit"],
  seed: 7,
};

/** A ready state for the fixture task. */
function ready(): DurableTaskState {
  const started = startDurableTask(registered(), "policy-v1");
  assert.deepEqual(started.problems, []);
  assert.ok(started.state);
  return started.state;
}

test("the retry schedule is reproducible from stable codes and the explicit seed", () => {
  const first = retrySchedule(policy, "network", 4);
  const second = retrySchedule(policy, "network", 4);
  assert.deepEqual(first, second);
  assert.deepEqual(first.map((decision) => decision.retry), [true, true, false, false]);
  assert.deepEqual(first.map((decision) => decision.attempt), [1, 2, 3, 4]);
  assert.equal(first[0]?.delayMs, first[0]?.delayMs);
  assert.ok((first[0]?.delayMs ?? 0) >= 50 && (first[0]?.delayMs ?? 0) <= 100);
  assert.ok((first[1]?.delayMs ?? 0) >= 100 && (first[1]?.delayMs ?? 0) <= 200);
  assert.equal(first[2]?.delayMs, 0);
});

test("a stable non-retryable code stops at once and invalid inputs are refused", () => {
  const refused = retryDecision(policy, "permission", 1);
  assert.equal(refused.retry, false);
  assert.equal(refused.delayMs, 0);
  assert.match(refused.reason, /not retryable/);

  assert.equal(retryDecision({ ...policy, maxAttempts: 0 }, "network", 1).retry, false);
  assert.equal(retryDecision({ ...policy, baseDelayMs: -1 }, "network", 1).retry, false);
  assert.equal(retryDecision({ ...policy, maxDelayMs: -1 }, "network", 1).retry, false);
  assert.equal(retryDecision({ ...policy, seed: 1.5 }, "network", 1).retry, false);
  assert.equal(retryDecision(policy, "network", 0).retry, false);

  const noDelay = retryDecision({ ...policy, baseDelayMs: 0, maxDelayMs: 0 }, "network", 1);
  assert.equal(noDelay.retry, true);
  assert.equal(noDelay.delayMs, 0);
});

test("the delay is capped by the policy maximum", () => {
  const capped = retryDecision({ ...policy, maxAttempts: 10, maxDelayMs: 150 }, "network", 4);
  assert.equal(capped.retry, true);
  assert.ok(capped.delayMs <= 150);
});

test("a stored step error exposes its code and any other error keeps the generic code", () => {
  assert.equal(errorCodeOf(new DurableStepError("network", "offline")), "network");
  assert.equal(errorCodeOf(new Error("plain")), "durable.step-failed");
  assert.equal(errorCodeOf(null), "durable.step-failed");
  assert.equal(errorCodeOf({ code: " " }), "durable.step-failed");
});

test("a runner retries the configured codes and replays the same delays", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-7-"));
  const replayRoot = mkdtempSync(join(tmpdir(), "mizzen-durable-7-replay-"));
  try {
    const original = await retrySchedule(policy, "network", 2);
    const delays: number[] = [];
    let attempts = 0;
    const result = await runDurableTask({
      root,
      state: ready(),
      plan: [
        {
          id: "compile",
          run: () => {
            attempts += 1;
            if (attempts < 3) throw new DurableStepError("network", "temporary outage");
            return sha256("context");
          },
        },
      ],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
      retry: policy,
      sleep: (delay) => { delays.push(delay); },
    });
    assert.deepEqual(result.problems, []);
    assert.equal(attempts, 3);
    assert.deepEqual(delays, original.map((decision) => decision.delayMs));
    assert.equal(result.state?.status, "done");

    const again: number[] = [];
    await runDurableTask({
      root: replayRoot,
      state: ready(),
      plan: [{
        id: "compile",
        run: () => {
          if (again.length < 2) throw new DurableStepError("network", "temporary outage");
          return sha256("context");
        },
      }],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
      retry: policy,
      sleep: (delay) => { again.push(delay); },
    });
    assert.deepEqual(again, delays);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(replayRoot, { recursive: true, force: true });
  }
});

test("a non-retryable failure stops after one attempt and the limit is bounded", async () => {
  const root = mkdtempSync(join(tmpdir(), "mizzen-durable-7-"));
  try {
    let permissionAttempts = 0;
    const refused = await runDurableTask({
      root,
      state: ready(),
      plan: [{ id: "compile", run: () => { permissionAttempts += 1; throw new DurableStepError("permission", "denied"); } }],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
      retry: policy,
      sleep: () => { throw new Error("must not wait"); },
    });
    assert.equal(permissionAttempts, 1);
    assert.equal(refused.problems[0]?.code, "durable.step-failed");

    let networkAttempts = 0;
    const exhausted = await runDurableTask({
      root,
      state: ready(),
      plan: [{ id: "compile", run: () => { networkAttempts += 1; throw new DurableStepError("network", "still offline"); } }],
      owner: "agent-writer",
      leaseTtlMs: 60_000,
      nowMs: () => 1,
      retry: policy,
      sleep: () => {},
    });
    assert.equal(networkAttempts, 3);
    assert.match(exhausted.problems[0]?.message ?? "", /after 3 attempt/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
