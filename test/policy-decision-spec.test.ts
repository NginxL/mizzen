/**
 * The Portable Policy Decision contract, checked against the fixtures the implementation and the installed case read.
 * Every denial must stay resource-free, every allowed decision must name what it touched, and the expected report must
 * carry the policy fingerprint and the fixed snapshot.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { POLICY_DECISION_VERSION } from "../src/contracts/version.ts";
import type {
  PolicyDecisionInput,
  PolicyDecisionReplayResult,
  PortablePolicyDecision,
} from "../src/contracts/permissions.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/policy-decision-spec", import.meta.url));

/** Reads one fixture file as the public input. */
function input(name: string): PolicyDecisionInput {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as PolicyDecisionInput;
}

/** Reads one expected replay result. */
function expected(name: string): PolicyDecisionReplayResult {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as PolicyDecisionReplayResult;
}

/** The same order the report promises: actor, capability, rule. */
function compare(a: PortablePolicyDecision, b: PortablePolicyDecision): number {
  const by = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return by(a.actor?.agent ?? "", b.actor?.agent ?? "") || by(a.capability, b.capability) || by(a.rule, b.rule);
}

test("the fixture names one policy, one snapshot, and every request", () => {
  const fixture = input("input.json");
  assert.equal(fixture.snapshot, "snap-2026-05-01");
  assert.equal((fixture.policy as { version: number }).version, 1);
  assert.ok(fixture.requests.length > 0);
  assert.ok(fixture.requests.every((request) => request.capability !== undefined));
});

test("the expected report is versioned, sorted, and matches every request", () => {
  const report = expected("expected.json").report;
  assert.ok(report !== undefined);
  assert.equal(report.version, POLICY_DECISION_VERSION);
  assert.equal(POLICY_DECISION_VERSION, 1);
  assert.equal(report.task, "docs-maintenance");
  assert.equal(report.snapshot, "snap-2026-05-01");
  assert.match(report.policy, /^[0-9a-f]{64}$/);
  assert.equal(report.decisions.length, input("input.json").requests.length);
  assert.deepEqual([...report.decisions].sort(compare), report.decisions, "decisions are sorted");
  assert.ok(report.decisions.every((decision) => decision.policy === report.policy));
});

test("an allowed decision names its resource and a denial never does", () => {
  const report = expected("expected.json").report;
  assert.ok(report !== undefined);
  for (const decision of report.decisions) {
    if (decision.decision === "allow") {
      assert.ok(decision.resource !== undefined, `${decision.rule} names its resource`);
      assert.equal(decision.denial, undefined);
    } else {
      assert.equal(decision.resource, undefined, `${decision.rule} leaks no resource`);
      assert.equal(decision.denial?.code, decision.rule);
      assert.equal(decision.denial?.policy, report.policy);
    }
  }
  const approved = report.decisions.find((decision) => decision.rule === "approval.granted");
  assert.equal(approved?.approval, "approval-write-1");
  assert.equal(approved?.resource?.id, "docs/guide.md");
});

test("a denial repeats none of the refused source or value", () => {
  const report = expected("expected.json").report;
  assert.ok(report !== undefined);
  const denied = JSON.stringify(report.decisions.filter((decision) => decision.decision === "deny"));
  for (const secret of [
    "staff/secrets.md",
    "\"secret\"",
    "docs/vendor.md",
    "\"vendors\"",
    "src/main.ts",
    "\"shell\"",
    "reports.internal.example",
  ]) {
    assert.equal(denied.includes(secret), false, `the denial does not repeat ${secret}`);
  }
});

test("an invalid policy is refused whole with its positioned diagnostic", () => {
  const result = expected("expected-invalid.json");
  assert.equal(result.report, undefined);
  assert.deepEqual(
    result.problems.map(({ path, code }) => ({ path, code })),
    [{ path: "/capabilities/write", code: "access-policy.write-unscoped" }],
  );
});
