// acc-030-policy-decision-spec: the compiled package replays one fixed policy and snapshot to the checked-in
// decisions, a reversed request list gives byte-identical canonical text, every denial stays free of the refused
// source or value, and an invalid policy is refused with its positioned diagnostic. The package is compiled into a
// temporary folder, so this exercises what a consumer installs, not the test sources. No authentication runs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as DecisionModule from "../../src/permissions/decision.ts";
import type * as Contracts from "../../src/contracts/index.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/policy-decision-spec/", import.meta.url));

let compiled: string;
let module: typeof DecisionModule;
let contracts: typeof Contracts;

/** Reads one checked-in fixture. */
function fixture(name: string): any {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8"));
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "policy-decision-package-"));
  execFileSync(
    process.execPath,
    [
      join(PACKAGE, "node_modules", "typescript", "bin", "tsc"),
      "-p",
      join(PACKAGE, "tsconfig.build.json"),
      "--outDir",
      join(compiled, "dist"),
    ],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  module = (await import(pathToFileURL(join(compiled, "dist", "permissions", "decision.js")).href)) as typeof DecisionModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1598 the installed package replays the fixed policy and snapshot to the expected decisions", () => {
  assert.equal(contracts.POLICY_DECISION_VERSION, 1);
  assert.deepEqual(module.replayPolicyDecisions(fixture("input.json")), fixture("expected.json"));
});

test("#1601 the installed package keeps the canonical report stable in any request order", () => {
  const input = fixture("input.json");
  const forward = module.replayPolicyDecisions(input);
  const reversed = module.replayPolicyDecisions({ ...input, requests: [...input.requests].reverse() });
  assert.ok(forward.report !== undefined && reversed.report !== undefined);
  assert.equal(
    module.canonicalPolicyDecisionReport(reversed.report),
    module.canonicalPolicyDecisionReport(forward.report),
  );
});

test("#1601 a denial from the installed package names no refused source or value", () => {
  const report = module.replayPolicyDecisions(fixture("input.json")).report;
  assert.ok(report !== undefined);
  const denied = report.decisions.filter((decision) => decision.decision === "deny");
  assert.ok(denied.length > 0);
  for (const decision of denied) {
    assert.equal(decision.resource, undefined);
    assert.equal(decision.denial?.code, decision.rule);
  }
  const text = JSON.stringify(denied);
  for (const secret of ["staff/secrets.md", "\"secret\"", "vendors", "src/main.ts", "reports.internal.example"]) {
    assert.equal(text.includes(secret), false, `the denial does not repeat ${secret}`);
  }
});

test("#1606 the installed package refuses an invalid policy with its positioned diagnostic", () => {
  assert.deepEqual(module.replayPolicyDecisions(fixture("invalid-policy.json")), fixture("expected-invalid.json"));
});

test("#1606 the installed case runs no authentication and no network", () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("the installed policy decision must not reach the network");
  };
  try {
    const report = module.replayPolicyDecisions(fixture("input.json")).report;
    assert.ok(report !== undefined);
    assert.equal(report.decisions.length, fixture("input.json").requests.length);
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(Object.keys(module).sort(), [
    "canonicalPolicyDecisionReport",
    "portableDecisionOf",
    "replayPolicyDecisions",
  ]);
});
