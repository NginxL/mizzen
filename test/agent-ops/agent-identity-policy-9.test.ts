import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessGrant, AccessPolicy } from "../../src/contracts/permissions.ts";
import { decideOperation } from "../../src/permissions/operation.ts";
import { accessPolicyFingerprint, parseAccessPolicy } from "../../src/permissions/policy.ts";

const policy: AccessPolicy = (() => {
  const result = parseAccessPolicy({
    version: 1,
    capabilities: { read: true, write: true },
    write: { paths: ["docs/**"], scope: { files: ["docs/**"] } },
    approvals: { write: true },
  });
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
})();

const request = {
  operation: "propose-edit" as const,
  task: "task-a",
  snapshot: "snapshot-a",
  actor: { agent: "agent-a", client: "cli/1.0", credential: "key-a" },
  delegator: { kind: "person" as const, id: "person-1", grant: "policy:parent" },
  path: "docs/guide.md",
  scope: { pages: [], blocks: [], collections: [], files: ["docs/guide.md"] },
};

const approval: AccessGrant = {
  id: "grant-1",
  capability: "write",
  principal: "person-1",
  decision: "approved",
  reason: "Approved for the guide.",
  snapshot: "snapshot-a",
  policy: accessPolicyFingerprint(policy),
  files: ["docs/guide.md"],
  actor: "agent-a",
  delegator: "person-1",
  action: "propose-edit",
  resource: "docs/guide.md",
};

test("an operation stays blocked until a matching approval is recorded", () => {
  assert.equal(decideOperation(policy, request).rule, "approval.required");
  const covered = decideOperation(policy, { ...request, approvals: [approval] });
  assert.equal(covered.allowed, true);
  assert.equal(covered.approval, "grant-1");
});

test("an approval for another action, resource, actor, or snapshot does not unblock it", () => {
  for (const changed of [
    { ...approval, action: "propose-publish" as const },
    { ...approval, resource: "docs/other.md" },
    { ...approval, actor: "agent-b" },
    { ...approval, delegator: "person-2" },
  ]) {
    const decision = decideOperation(policy, { ...request, approvals: [changed] });
    assert.equal(decision.allowed, false);
    assert.equal(decision.rule, "approval.scope");
  }
  const stale = decideOperation(policy, { ...request, snapshot: "snapshot-b", approvals: [approval] });
  assert.equal(stale.rule, "approval.stale");
});
