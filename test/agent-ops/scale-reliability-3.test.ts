// acc-029-scale-reliability-3: a bounded worker pool alternates read and task work, so a mixed workload stays inside its budget and reads still complete.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFairScheduler } from "../../src/runtime/scheduler.ts";

/** A promise resolved by the returned function. */
function gate(): { readonly promise: Promise<void>; readonly open: () => void } {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test("workers are positive and bounded", async () => {
  assert.throws(() => createFairScheduler({ workers: 0 }), RangeError);
  assert.throws(() => createFairScheduler({ workers: 1.5 }), RangeError);

  const scheduler = createFairScheduler({ workers: 2 });
  let running = 0;
  let highest = 0;
  const release = gate();
  const jobs = Array.from({ length: 8 }, (_, index) =>
    scheduler.run("read", async () => {
      running += 1;
      highest = Math.max(highest, running);
      await release.promise;
      running -= 1;
      return index;
    }),
  );
  await tick();
  assert.equal(scheduler.active, 2);
  assert.equal(scheduler.pending, 6);
  release.open();
  assert.deepEqual(await Promise.all(jobs), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(highest, 2);
  assert.equal(scheduler.active, 0);
  assert.equal(scheduler.pending, 0);
});

test("reads make progress beside a long task without starving the tasks", async () => {
  const scheduler = createFairScheduler({ workers: 1 });
  const big = gate();
  const order: string[] = [];

  const long = scheduler.run("task", async () => {
    order.push("big");
    await big.promise;
  });
  const reads = Array.from({ length: 5 }, (_, index) =>
    scheduler.run("read", () => {
      order.push(`read-${index}`);
    }),
  );
  const tasks = Array.from({ length: 5 }, (_, index) =>
    scheduler.run("task", () => {
      order.push(`task-${index}`);
    }),
  );

  await tick();
  assert.deepEqual(order, ["big"], "the long task owns the one worker until it finishes");
  big.open();
  await Promise.all([long, ...reads, ...tasks]);

  assert.deepEqual(
    order.filter((entry) => entry.startsWith("read-")),
    ["read-0", "read-1", "read-2", "read-3", "read-4"],
    "reads keep their submission order",
  );
  assert.deepEqual(
    order.filter((entry) => entry === "big" || entry.startsWith("task-")),
    ["big", "task-0", "task-1", "task-2", "task-3", "task-4"],
    "tasks keep their submission order",
  );
  const firstTask = order.indexOf("task-0");
  assert.ok(order.indexOf("read-0") < firstTask, "a read is served before the next big task");
});

test("a failed job rejects alone and frees its worker", async () => {
  const scheduler = createFairScheduler({ workers: 1 });
  const failed = scheduler.run("task", () => {
    throw new Error("boom");
  });
  const after = scheduler.run("read", () => 42);
  await assert.rejects(failed, /boom/);
  assert.equal(await after, 42);
  assert.equal(scheduler.active, 0);
});
