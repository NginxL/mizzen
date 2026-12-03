import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessPolicy, AgentIdentity } from "../../src/contracts/permissions.ts";
import { decideOperation, operationCapability } from "../../src/permissions/operation.ts";
import { parseAccessPolicy } from "../../src/permissions/policy.ts";

const reader: AgentIdentity = { agent: "agent-reader", client: "mcp/0.9", credential: "key-reader" };
const base = { task: "task-a", snapshot: "snapshot-a", actor: reader };

const readOnly: AccessPolicy = (() => {
  const result = parseAccessPolicy({ version: 1, capabilities: { read: true } });
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
})();

test("a read-only actor cannot propose an edit or a publication through any tool", () => {
  assert.equal(decideOperation(readOnly, { ...base, operation: "read" }).allowed, true);
  for (const operation of ["propose-edit", "propose-publish", "execute"] as const) {
    const decision = decideOperation(readOnly, { ...base, operation });
    assert.equal(decision.allowed, false);
    assert.equal(decision.rule, `capability.${operationCapability(operation)}`);
  }
});

test("a granted edit still waits for its own approval", () => {
  const result = parseAccessPolicy({
    version: 1,
    capabilities: { read: true, write: true },
    write: { paths: ["docs/**"], scope: { files: ["docs/**"] } },
    approvals: { write: true },
  });
  assert.ok(result.policy !== undefined);
  const decision = decideOperation(result.policy, {
    ...base,
    operation: "propose-edit",
    path: "docs/guide.md",
    scope: { pages: [], blocks: [], collections: [], files: ["docs/guide.md"] },
  });
  assert.equal(decision.allowed, false);
  assert.equal(decision.rule, "approval.required");
  assert.equal(decision.capability, "write");
});
