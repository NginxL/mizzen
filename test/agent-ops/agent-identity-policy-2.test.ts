import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessAuditRecord, AccessGrant, AccessPolicy, AgentDelegation } from "../../src/contracts/permissions.ts";
import { auditLine } from "../../src/permissions/audit.ts";
import { auditOf, decideAccess } from "../../src/permissions/evaluate.ts";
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

const agent = { agent: "agent-a", client: "cli/1.0", credential: "key-a" };
const person: AgentDelegation = { kind: "person", id: "person-1", grant: "policy:parent" };
const service: AgentDelegation = { kind: "service", id: "service-1", grant: "policy:parent" };

function requestFor(delegator: AgentDelegation, approvals: readonly AccessGrant[] = []) {
  return {
    capability: "write" as const,
    task: "task-a",
    snapshot: "snapshot-a",
    actor: agent,
    delegator,
    path: "docs/guide.md",
    scope: { pages: [], blocks: [], collections: [], files: ["docs/guide.md"] },
    approvals,
  };
}

function grantFor(delegator: AgentDelegation, id: string): AccessGrant {
  return {
    id,
    capability: "write",
    principal: delegator.id,
    decision: "approved",
    reason: "Approved for the guide.",
    snapshot: "snapshot-a",
    policy: accessPolicyFingerprint(policy),
    files: ["docs/guide.md"],
    actor: agent.agent,
    delegator: delegator.id,
  };
}

function record(delegator: AgentDelegation, id: string): Record<string, unknown> {
  const request = requestFor(delegator, [grantFor(delegator, id)]);
  const decision = decideAccess(policy, request);
  assert.equal(decision.allowed, true);
  return JSON.parse(auditLine(auditOf(policy, request, decision))) as Record<string, unknown>;
}

test("a person and a service delegation stay distinct and keep their own grant", () => {
  const personRecord = record(person, "grant-person");
  const serviceRecord = record(service, "grant-service");
  assert.equal(personRecord.actor, "agent-a");
  assert.equal(personRecord.delegator, "person-1");
  assert.equal(personRecord.approval, "grant-person");
  assert.equal(serviceRecord.delegator, "service-1");
  assert.equal(serviceRecord.approval, "grant-service");
  assert.notEqual(personRecord.approval, serviceRecord.approval);
});

test("replaying the same policy and inputs keeps the same grant and decision", () => {
  const request = requestFor(person, [grantFor(person, "grant-person")]);
  const first = decideAccess(policy, request);
  const replay = decideAccess(policy, request);
  assert.deepEqual(replay, first);
  const firstAudit: AccessAuditRecord = auditOf(policy, request, first);
  assert.deepEqual(auditOf(policy, request, replay), firstAudit);
  assert.equal(firstAudit.approval, "grant-person");
});

test("a grant issued to another delegator never covers this one", () => {
  const denied = decideAccess(policy, requestFor(service, [grantFor(person, "grant-person")]));
  assert.equal(denied.allowed, false);
  assert.equal(denied.rule, "approval.scope");
});
