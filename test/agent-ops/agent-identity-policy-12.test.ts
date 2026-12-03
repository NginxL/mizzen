import assert from "node:assert/strict";
import { test } from "node:test";
import type { AccessGrant, AccessPolicy, AgentDelegation, AgentIdentity } from "../../src/contracts/permissions.ts";
import { auditLine } from "../../src/permissions/audit.ts";
import { denialOf } from "../../src/permissions/denial.ts";
import { auditOf } from "../../src/permissions/evaluate.ts";
import { startAgentSession } from "../../src/permissions/identity.ts";
import { decideLocked, policyLockOf } from "../../src/permissions/lock.ts";
import { decideOperation } from "../../src/permissions/operation.ts";
import { accessPolicyFingerprint, parseAccessPolicy } from "../../src/permissions/policy.ts";
import { omitClassifiedFields } from "../../src/permissions/redact.ts";

const policy: AccessPolicy = (() => {
  const result = parseAccessPolicy({
    version: 1,
    capabilities: { read: true, write: true },
    read: { pages: ["docs/**"], classifications: ["public", "internal"] },
    write: { paths: ["docs/**"], scope: { files: ["docs/**"] } },
    approvals: { write: true },
  });
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.policy !== undefined);
  return result.policy;
})();

const writer: AgentIdentity = { agent: "agent-writer", client: "cli/1.0", credential: "key-writer" };
const reader: AgentIdentity = { agent: "agent-reader", client: "mcp/0.9", credential: "key-reader" };
const person: AgentDelegation = { kind: "person", id: "person-1", grant: "policy:parent" };
const service: AgentDelegation = { kind: "service", id: "service-1", grant: "policy:parent" };

const base = { task: "task-a", snapshot: "snapshot-a" };
const edit = {
  ...base,
  operation: "propose-edit" as const,
  path: "docs/guide.md",
  scope: { pages: [], blocks: [], collections: [], files: ["docs/guide.md"] },
};

const approval: AccessGrant = {
  id: "grant-writer",
  capability: "write",
  principal: person.id,
  decision: "approved",
  reason: "Approved for the guide.",
  snapshot: base.snapshot,
  policy: accessPolicyFingerprint(policy),
  files: ["docs/guide.md"],
  actor: writer.agent,
  delegator: person.id,
  action: "propose-edit",
  resource: "docs/guide.md",
};

test("only the authorized agent edits, and every action is attributed to actor and delegator", () => {
  const writerSession = startAgentSession(writer, "Edit the guide.", policy);
  const readerSession = startAgentSession(reader, "Edit the guide.", policy);
  assert.notEqual(writerSession.id, readerSession.id);
  assert.deepEqual(writerSession.policyLock, policyLockOf(policy));

  const writerRead = decideLocked(policy, writerSession.policyLock!, {
    ...base,
    capability: "read",
    actor: writer,
    delegator: person,
    resource: { kind: "page", id: "docs/guide.md" },
  });
  assert.equal(writerRead.allowed, true);

  const writerEdit = decideOperation(policy, {
    ...edit,
    actor: writer,
    delegator: person,
    approvals: [approval],
  });
  assert.equal(writerEdit.allowed, true);
  assert.equal(writerEdit.approval, "grant-writer");

  const readerEdit = decideOperation(policy, { ...edit, actor: reader, delegator: service });
  assert.equal(readerEdit.allowed, false);
  assert.equal(readerEdit.rule, "approval.required");

  const readerLine = JSON.parse(
    auditLine(auditOf(policy, { ...edit, capability: "write", actor: reader, delegator: service }, readerEdit)),
  ) as Record<string, unknown>;
  assert.equal(readerLine.actor, "agent-reader");
  assert.equal(readerLine.delegator, "service-1");
  assert.equal(readerLine.approval, null);

  const writerLine = JSON.parse(
    auditLine(auditOf(policy, { ...edit, capability: "write", actor: writer, delegator: person }, writerEdit)),
  ) as Record<string, unknown>;
  assert.equal(writerLine.actor, "agent-writer");
  assert.equal(writerLine.delegator, "person-1");
  assert.equal(writerLine.approval, "grant-writer");
});

test("least privilege stops the reader across every operation and keeps restricted data out", () => {
  const readerSession = startAgentSession(reader, "Edit the guide.", policy);
  const lock = readerSession.policyLock!;

  const read = {
    ...base,
    capability: "read" as const,
    actor: reader,
    delegator: service,
    resource: { kind: "page" as const, id: "docs/guide.md" },
  };
  assert.equal(decideLocked(policy, lock, read).allowed, true);

  const denied = decideOperation(policy, { ...edit, actor: reader, delegator: service });
  const denial = denialOf(policy, { ...edit, capability: "write", actor: reader, delegator: service }, denied);
  assert.equal(denial?.scope, "write");
  assert.equal(JSON.stringify(denial).includes("docs/guide.md"), false);

  const publish = decideOperation(policy, { ...base, operation: "propose-publish", actor: reader, delegator: service });
  assert.equal(publish.rule, "capability.publish");

  const context = omitClassifiedFields(policy, {
    title: { classification: "public", value: "Guide" },
    note: { classification: "internal", value: "Staff note" },
    statement: { classification: "restricted", value: "restricted-value" },
  });
  assert.deepEqual(Object.keys(context), ["title", "note"]);
  assert.equal(JSON.stringify(context).includes("restricted-value"), false);
});
