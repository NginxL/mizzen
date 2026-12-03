// acc-029-scale-reliability-9: a failed writer or provider serves authorized reads on a healthy snapshot with an explicit degraded status, and denies unauthorized reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessDecision } from "../../src/contracts/permissions.ts";
import { degradedRead, degradedStatus } from "../../src/mcp/gateway/degraded.ts";
import { healthReport } from "../../src/mcp/health.ts";

const allow: AccessDecision = { allowed: true, capability: "read", rule: "read.public", reason: "The page is public." };
const deny: AccessDecision = { allowed: false, capability: "read", rule: "read.audience", reason: "The reader lacks the docs audience." };

test("writer and provider failures are named in a fixed order and make the session read-only", () => {
  const healthy = degradedStatus("snap-a");
  assert.deepEqual(healthy, { version: 1, status: "healthy", snapshot: "snap-a", reasons: [], readOnly: false });

  const degraded = degradedStatus("snap-a", { provider: "The search provider timed out.", writer: "The writer cannot commit." });
  assert.deepEqual(degraded, {
    version: 1,
    status: "degraded",
    snapshot: "snap-a",
    reasons: ["The writer cannot commit.", "The search provider timed out."],
    readOnly: true,
  });
  assert.deepEqual(degradedStatus("snap-a", { writer: "  " }), healthy, "an empty reason is not a failure");
});

test("an authorized read is served on the pinned snapshot while a writer is down", () => {
  const result = degradedRead({
    snapshot: "snap-a",
    causes: { writer: "The writer cannot commit." },
    decision: allow,
    read: () => "# Install\n",
  });
  assert.equal(result.status.status, "degraded");
  assert.equal(result.status.readOnly, true);
  assert.equal(result.allowed, true);
  assert.equal(result.content, "# Install\n");
});

test("an unauthorized read stays unauthorized and returns no content", () => {
  const result = degradedRead({
    snapshot: "snap-a",
    causes: { provider: "The search provider is unavailable." },
    decision: deny,
    read: () => "restricted body",
  });
  assert.equal(result.status.status, "degraded");
  assert.equal(result.allowed, false);
  assert.equal(result.content, undefined);
  assert.equal(result.decision.reason, deny.reason);
});

test("a failed provider without a healthy snapshot serves nothing", () => {
  const result = degradedRead({
    snapshot: "",
    causes: { provider: "The search provider is unavailable." },
    decision: allow,
    read: () => "body",
  });
  assert.equal(result.allowed, false);
  assert.equal(result.content, undefined);
});

test("the CLI health report names the same degraded mode and is never ready", () => {
  const report = healthReport({
    transport: "stdio",
    project: "default",
    snapshot: "snap-a",
    contract: { version: 1, sessionVersion: 1, agreed: ["read"], missing: [] },
    queue: { running: 0, waiting: 0, maxInFlight: 4, maxQueue: 8 },
    sessions: { open: 1, max: 16 },
    authenticated: true,
    degraded: ["The writer cannot commit."],
  });
  assert.equal(report.status, "degraded");
  assert.equal(report.ready, false);
  assert.deepEqual(report.degraded, ["The writer cannot commit."]);
  assert.equal(report.snapshot, "snap-a");
});
