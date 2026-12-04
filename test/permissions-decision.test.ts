/**
 * Replay one fixed policy and snapshot into portable decisions: the result matches the checked-in expectation, a
 * reversed request list gives byte-identical canonical text, a denial keeps the refused resource out, and a policy
 * change gives another fingerprint and another decision.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { PolicyDecisionInput } from "../src/contracts/permissions.ts";
import {
  canonicalPolicyDecisionReport,
  portableDecisionOf,
  replayPolicyDecisions,
} from "../src/permissions/decision.ts";
import { accessPolicyFingerprint, parseAccessPolicy } from "../src/permissions/policy.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/policy-decision-spec", import.meta.url));

/** Reads one fixture file as the public input. */
function input(name: string): PolicyDecisionInput {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as PolicyDecisionInput;
}

/** Reads the expected replay result. */
function expected(name: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8"));
}

test("the fixed policy and snapshot replay to the checked-in decisions", () => {
  assert.deepEqual(replayPolicyDecisions(input("input.json")), expected("expected.json"));
});

test("a reversed request list gives byte-identical canonical text", () => {
  const fixture = input("input.json");
  const forward = replayPolicyDecisions(fixture);
  const reversed = replayPolicyDecisions({ ...fixture, requests: [...fixture.requests].reverse() });
  assert.ok(forward.report !== undefined && reversed.report !== undefined);
  assert.equal(canonicalPolicyDecisionReport(reversed.report), canonicalPolicyDecisionReport(forward.report));
});

test("replaying twice returns the same bytes", () => {
  const first = replayPolicyDecisions(input("input.json")).report;
  const second = replayPolicyDecisions(input("input.json")).report;
  assert.ok(first !== undefined && second !== undefined);
  assert.equal(canonicalPolicyDecisionReport(second), canonicalPolicyDecisionReport(first));
});

test("a denial carries the machine-readable code and no refused source or value", () => {
  const report = replayPolicyDecisions(input("input.json")).report;
  assert.ok(report !== undefined);
  const denied = report.decisions.filter((decision) => decision.decision === "deny");
  assert.ok(denied.length > 0);
  for (const decision of denied) {
    assert.equal(decision.resource, undefined);
    assert.equal(decision.denial?.code, decision.rule);
    assert.equal(decision.denial?.scope, decision.capability);
    assert.equal(decision.denial?.policy, report.policy);
  }
  const text = JSON.stringify(denied);
  for (const secret of ["staff/secrets.md", "\"secret\"", "vendors", "src/main.ts", "reports.internal.example"]) {
    assert.equal(text.includes(secret), false, `the denial does not repeat ${secret}`);
  }
});

test("an allowed write names the approval that covered it", () => {
  const report = replayPolicyDecisions(input("input.json")).report;
  assert.ok(report !== undefined);
  const write = report.decisions.find((decision) => decision.capability === "write" && decision.decision === "allow");
  assert.equal(write?.approval, "approval-write-1");
  assert.equal(write?.resource?.kind, "path");
  assert.equal(write?.resource?.id, "docs/guide.md");
});

test("an unattributed request keeps a null actor", () => {
  const parsed = parseAccessPolicy(input("input.json").policy);
  assert.ok(parsed.policy !== undefined);
  const decision = portableDecisionOf(parsed.policy, {
    capability: "read",
    task: "docs-maintenance",
    snapshot: "snap-2026-05-01",
    resource: { kind: "page", id: "docs/index.md" },
  });
  assert.equal(decision.actor, null);
  assert.equal(decision.decision, "allow");
});

test("a changed policy gives another fingerprint and another decision", () => {
  const fixture = input("input.json");
  const parsed = parseAccessPolicy(fixture.policy);
  assert.ok(parsed.policy !== undefined);
  const changed = parseAccessPolicy({
    ...(fixture.policy as Record<string, unknown>),
    read: { ...(fixture.policy as { read: Record<string, unknown> }).read, public: false },
  });
  assert.ok(changed.policy !== undefined);

  assert.notEqual(accessPolicyFingerprint(changed.policy), accessPolicyFingerprint(parsed.policy));
  const request = fixture.requests[0]!;
  const before = portableDecisionOf(parsed.policy, { ...request, task: "docs-maintenance", snapshot: fixture.snapshot });
  const after = portableDecisionOf(changed.policy, { ...request, task: "docs-maintenance", snapshot: fixture.snapshot });
  assert.equal(before.decision, "allow");
  assert.equal(after.decision, "deny");
  assert.equal(after.rule, "read.public");
});

test("an invalid policy is refused whole with its positioned diagnostic", () => {
  assert.deepEqual(replayPolicyDecisions(input("invalid-policy.json")), expected("expected-invalid.json"));
});

test("an empty snapshot is refused before any decision", () => {
  const result = replayPolicyDecisions({ ...input("input.json"), snapshot: "  " });
  assert.equal(result.report, undefined);
  assert.deepEqual(
    result.problems.map(({ path, code }) => ({ path, code })),
    [{ path: "/snapshot", code: "policy-decision.invalid-replay" }],
  );
});
