/** Redacted gateway health: fixed fixtures drive healthy, degraded, and unhealthy reports, and no secret reaches one. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { healthReport, type HealthInput } from "../../src/mcp/health.ts";
import { copyFixture, harness } from "../mcp-helpers.ts";

const FIXTURES = fileURLToPath(new URL("../fixtures/agent-gateway/health/", import.meta.url));

const report = (name: string): ReturnType<typeof healthReport> =>
  healthReport(JSON.parse(readFileSync(`${FIXTURES}${name}.json`, "utf8")) as HealthInput);

test("the fixed health samples report healthy, degraded, and unhealthy, and no secret reaches a report", () => {
  const healthy = report("healthy");
  assert.equal(healthy.status, "healthy");
  assert.equal(healthy.ready, true);
  assert.equal(healthy.transport.remote, false);
  assert.deepEqual(healthy.problems, []);

  const degraded = report("degraded");
  assert.equal(degraded.status, "degraded");
  assert.equal(degraded.ready, false);
  assert.deepEqual(degraded.contract.missing, ["editing"]);
  assert.equal(degraded.queue.waiting, 2);

  const unhealthy = report("unhealthy");
  assert.equal(unhealthy.status, "unhealthy");
  assert.equal(unhealthy.ready, false);
  assert.equal(unhealthy.transport.remote, true);
  assert.match(unhealthy.problems.join(" "), /built/);
  assert.match(unhealthy.problems.join(" "), /authenticated/);

  for (const value of [healthy, degraded, unhealthy]) {
    const text = JSON.stringify(value);
    assert.doesNotMatch(text, /key-secret/);
    assert.doesNotMatch(text, /credential/i);
    assert.doesNotMatch(text, /\/(Users|home|tmp)\//);
  }
});

test("a live server reports its transport, queue, contract, and sessions without leaking its paths", async () => {
  const h = await harness(copyFixture("docs-site"), { limits: { maxQueue: 1 } });
  try {
    const before = h.server.health("stdio");
    assert.equal(before.status, "healthy");
    assert.equal(before.ready, true);
    assert.equal(before.project, "default");
    assert.equal(before.snapshot, h.site.snapshot);
    assert.deepEqual(before.sessions, { open: 0, max: 16 });

    await h.rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {
        experimental: {
          mizzen: {
            contractVersion: 1,
            capabilities: { tools: true, resources: false, notifications: false, progress: false, longRunningTasks: false, approvals: false, editing: false, cursors: false },
          },
        },
      },
    });
    const after = h.server.health("loopback");
    assert.equal(after.status, "degraded");
    assert.equal(after.ready, false);
    assert.equal(after.transport.kind, "loopback");
    assert.equal(after.sessions.open, 1);
    assert.ok(after.contract.missing.includes("editing"));

    const remote = h.server.health("remote");
    assert.equal(remote.status, "unhealthy");
    assert.equal(remote.ready, false);
    assert.match(remote.problems.join(" "), /authenticated/);

    assert.doesNotMatch(JSON.stringify([before, after, remote]), new RegExp(h.root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  } finally {
    await h.close();
  }
});
