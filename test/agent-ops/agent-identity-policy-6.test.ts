import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessPolicy, AgentIdentity } from "../../src/contracts/permissions.ts";
import { decideAccess, executeRule } from "../../src/permissions/evaluate.ts";
import { parseAccessPolicy } from "../../src/permissions/policy.ts";

const agent: AgentIdentity = { agent: "agent-runner", client: "cli/1.0", credential: "key-runner" };
const base = { task: "task-a", snapshot: "snapshot-a", actor: agent, capability: "execute" as const };

function policy(value: Record<string, unknown>): AccessPolicy {
  const result = parseAccessPolicy({ version: 1, ...value });
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
}

const executed = policy({
  capabilities: { execute: true },
  check: { runners: [{ name: "links", inputs: ["site"], resources: ["pages"], arguments: ["--strict", "--no-network"] }] },
  approvals: { execute: false },
});

const request = { ...base, runner: "links", inputs: ["site"], resources: ["pages"] };

test("a disallowed argument is denied before the runner starts", () => {
  assert.equal(decideAccess(executed, { ...request, arguments: ["--strict"] }).allowed, true);
  assert.equal(decideAccess(executed, { ...request, arguments: ["--strict", "--no-network"] }).allowed, true);
  for (const arguments_ of [["--exec"], ["--strict", "--exec"], ["--strict; rm -rf /"]]) {
    const decision = executeRule(executed, { ...request, arguments: arguments_ });
    assert.equal(decision.allowed, false);
    assert.equal(decision.rule, "execute.arguments");
  }
});

test("a runner grant without arguments allows none", () => {
  const silent = policy({
    capabilities: { execute: true },
    check: { runners: [{ name: "links", inputs: ["site"], resources: ["pages"] }] },
    approvals: { execute: false },
  });
  assert.equal(decideAccess(silent, { ...request, arguments: ["--strict"] }).rule, "execute.arguments");
  assert.equal(decideAccess(silent, request).allowed, true);
});
