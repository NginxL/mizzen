import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessPolicy, AgentIdentity } from "../../src/contracts/permissions.ts";
import { decideOperation } from "../../src/permissions/operation.ts";
import { parseAccessPolicy } from "../../src/permissions/policy.ts";
import { ACCESS_OPERATION_RISK, operationRisk } from "../../src/permissions/risk.ts";

const writer: AgentIdentity = { agent: "agent-writer", client: "cli/1.0", credential: "key-writer" };
const base = { task: "task-a", snapshot: "snapshot-a", actor: writer };

function policy(value: Record<string, unknown>): AccessPolicy {
  const result = parseAccessPolicy({ version: 1, ...value });
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
}

test("operations receive their declared risk level", () => {
  const access = policy({ capabilities: { write: true }, write: { paths: ["docs/**"], scope: { files: ["docs/**"] } }, approvals: { write: false } });
  const request = {
    ...base,
    operation: "propose-edit" as const,
    path: "docs/guide.md",
    scope: { pages: [], blocks: [], collections: [], files: ["docs/guide.md"] },
  };
  const decision = decideOperation(access, request);
  assert.equal(decision.allowed, true);
  assert.equal(decision.risk, "medium");
  assert.equal(operationRisk("propose-edit").risk, "medium");
});

test("a reserved operation is never covered by a lower scope", () => {
  const editOnly = policy({ capabilities: { write: true }, write: { paths: ["docs/**"], scope: { files: ["docs/**"] } }, approvals: { write: false } });
  const decision = decideOperation(editOnly, { ...base, operation: "propose-publish" });
  assert.equal(decision.allowed, false);
  assert.equal(decision.rule, "capability.publish");
  assert.equal(decision.risk, "high");
  assert.equal(ACCESS_OPERATION_RISK.find((entry) => entry.operation === "propose-publish")?.reserved, true);
});
