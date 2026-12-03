/** Issue #1865: audit integrity and public privacy, from allowed and denied operations to receipts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AuditRecorder,
  auditEventHashOf,
  auditJson,
  auditMarkdown,
  exportAudit,
  exportAuditJson,
  parseAudit,
  queryAudit,
  retainAudit,
  verifyAudit,
} from "../../src/trace/audit.ts";
import { AUDIT_SECRET, AUDIT_SNAPSHOT, AUDIT_TASK, auditCopy, auditFixture } from "../audit-fixture.ts";

test("the fixture verifies, and a modified record is invalid", () => {
  const audit = auditFixture();
  const verified = verifyAudit(audit);
  assert.equal(verified.ok, true);
  assert.equal(verified.id, audit.id);

  const edited = auditCopy(audit);
  edited.events[0].outcome = "denied";
  const problems = parseAudit(edited).problems;
  assert.equal(problems.some((problem) => problem.code === "audit.hash"), true);
  assert.equal(verifyAudit(edited).ok, false);
});

test("rehashing a modified event still breaks the chain and the ledger id", () => {
  const edited = auditCopy(auditFixture());
  edited.events[0].outcome = "denied";
  const { hash: _old, ...rest } = edited.events[0];
  edited.events[0].hash = auditEventHashOf(rest);
  const codes = parseAudit(edited).problems.map((problem) => problem.code);
  assert.equal(codes.includes("audit.chain"), true);
  assert.equal(codes.includes("audit.id"), true);
});

test("silently deleting an event is refused unless a retention receipt names it", () => {
  const edited = auditCopy(auditFixture());
  edited.events.splice(1, 1);
  const codes = parseAudit(edited).problems.map((problem) => problem.code);
  assert.equal(codes.includes("audit.sequence"), true);
  assert.equal(codes.includes("audit.chain"), true);

  const retained = retainAudit(auditFixture(), {
    before: "2026-03-01T10:02:00Z",
    policy: "policy.retention-30d",
  });
  assert.deepEqual(verifyAudit(retained.audit).problems, []);
});

test("allowed and denied operations lead to their receipts and outcomes", () => {
  const audit = auditFixture();
  const read = queryAudit(audit, { action: "read" })[0]!;
  const edit = queryAudit(audit, { action: "propose-edit" })[0]!;
  const execute = queryAudit(audit, { action: "execute" })[0]!;
  const publish = queryAudit(audit, { action: "propose-publish" })[0]!;
  assert.equal(read.outcome, "allowed");
  assert.equal(read.receipt, "read.receipt.json");
  assert.equal(edit.outcome, "allowed");
  assert.equal(edit.receipt, "edit.proof.json");
  assert.equal(execute.outcome, "denied");
  assert.equal(execute.receipt, null);
  assert.equal(execute.reason, "The policy does not grant execute.");
  assert.equal(publish.outcome, "failed");
  assert.equal(publish.receipt, null);
  assert.equal(parseAudit(audit).problems.length, 0);
});

test("every public export omits the fixture secret", () => {
  const audit = auditFixture();
  const exported = exportAudit(audit);
  assert.equal(exportAuditJson(exported).includes(AUDIT_SECRET), false);
  assert.equal(auditJson(audit.events).includes(AUDIT_SECRET), false);
  assert.equal(auditMarkdown(audit.events).includes(AUDIT_SECRET), false);
  assert.deepEqual(parseAudit(exported.document).problems, []);
});

test("a recorded allow and deny survive verification, query, alerts, and export", () => {
  const recorder = new AuditRecorder();
  recorder.append({
    task: AUDIT_TASK,
    actor: { agent: "agent-writer", client: "cli/1.0" },
    delegator: { kind: "person", id: "person-armin", grant: "f".repeat(64) },
    session: "session-install",
    action: "read",
    capability: "read",
    resource: "docs/install.md",
    repository: "velella-sh/mizzen",
    policy: "policy.read-public",
    snapshot: AUDIT_SNAPSHOT.id,
    outcome: "allowed",
    receipt: "read.receipt.json",
    reason: `token=${AUDIT_SECRET}`,
    at: "2026-03-01T10:00:00Z",
  });
  recorder.append({
    task: AUDIT_TASK,
    actor: { agent: "agent-writer", client: "cli/1.0" },
    delegator: { kind: "person", id: "person-armin", grant: "f".repeat(64) },
    session: "session-install",
    action: "execute",
    capability: "execute",
    resource: "runner/doctor",
    repository: "velella-sh/mizzen",
    policy: "policy.execute-grant",
    snapshot: AUDIT_SNAPSHOT.id,
    outcome: "denied",
    reason: "The policy does not grant execute.",
    at: "2026-03-01T10:01:00Z",
  });
  const audit = recorder.document();
  assert.equal(verifyAudit(audit).ok, true);
  const allowed = queryAudit(audit, { outcome: "allowed" });
  assert.deepEqual(allowed.map((event) => event.receipt), ["read.receipt.json"]);
  const denied = queryAudit(audit, { outcome: "denied" });
  assert.equal(denied.length, 1);
  assert.equal(denied[0]!.receipt, null);
  const exported = exportAudit(audit);
  assert.equal(exportAuditJson(exported).includes(AUDIT_SECRET), false);
  assert.equal(JSON.stringify(audit).includes(AUDIT_SECRET), false);
});
