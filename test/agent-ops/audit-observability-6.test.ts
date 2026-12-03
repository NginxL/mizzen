/** Issue #1853: redaction and retention happen at export, and every deletion leaves a receipt. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AuditRecordError, AuditRecorder, exportAudit, exportAuditJson, parseAudit, retainAudit, verifyAudit } from "../../src/trace/audit.ts";
import { AUDIT_SECRET, AUDIT_SNAPSHOT, AUDIT_TASK, auditFixture } from "../audit-fixture.ts";

test("export carries only the authorized projection and no synthetic secret", () => {
  const audit = auditFixture();
  const exported = exportAudit(audit);
  assert.match(exported.filename, /^audit-[0-9a-f]{12}\.json$/);
  assert.deepEqual(parseAudit(exported.document).problems, []);
  assert.equal(exported.document.id, audit.id);
  assert.equal(exportAuditJson(exported).includes(AUDIT_SECRET), false);
  assert.equal(exported.document.events.length, audit.events.length);
});

test("a recorded local path or secret is redacted before it is stored", () => {
  const recorder = new AuditRecorder();
  const event = recorder.append({
    task: AUDIT_TASK,
    action: "read",
    capability: "read",
    resource: "/Users/armin/private.md",
    policy: "policy.read-public",
    snapshot: AUDIT_SNAPSHOT.id,
    outcome: "allowed",
    reason: `token=${AUDIT_SECRET}`,
  });
  assert.equal(event.resource, "[redacted-path]");
  assert.equal(JSON.stringify(recorder.document()).includes(AUDIT_SECRET), false);
});

test("retention removes old events, keeps survivors byte-identical, and records a receipt", () => {
  const audit = auditFixture();
  const retained = retainAudit(audit, {
    before: "2026-03-01T10:02:00Z",
    policy: "policy.retention-30d",
    at: "2026-04-01T00:00:00Z",
  });
  assert.ok(retained.receipt !== undefined);
  assert.deepEqual(retained.receipt.removed, [
    { sequence: 0, hash: audit.events[0]!.hash },
    { sequence: 1, hash: audit.events[1]!.hash },
  ]);
  assert.equal(retained.receipt.at, "2026-04-01T00:00:00Z");
  assert.equal(retained.receipt.policy, "policy.retention-30d");
  assert.deepEqual(retained.audit.events, [audit.events[2]!, audit.events[3]!]);
  assert.notEqual(retained.audit.id, audit.id);
  assert.deepEqual(verifyAudit(retained.audit).problems, []);
  assert.equal(JSON.stringify(retained.audit).includes(AUDIT_SECRET), false);
  assert.deepEqual(retained.audit.retention, [retained.receipt]);
  assert.deepEqual(parseAudit(exportAudit(retained.audit).document).problems, []);
});

test("nothing is removed when nothing is old enough, and an age-less event is kept", () => {
  const audit = auditFixture();
  const unchanged = retainAudit(audit, { before: "2026-02-01T00:00:00Z", policy: "policy.retention-30d" });
  assert.equal(unchanged.receipt, undefined);
  assert.deepEqual(unchanged.audit, audit);

  const recorder = new AuditRecorder();
  recorder.append({
    task: AUDIT_TASK,
    action: "read",
    capability: "read",
    policy: "policy.read-public",
    snapshot: AUDIT_SNAPSHOT.id,
    outcome: "allowed",
  });
  const kept = retainAudit(recorder.document(), { before: "2030-01-01T00:00:00Z", policy: "policy.retention-30d" });
  assert.equal(kept.receipt, undefined);
  assert.equal(kept.audit.events.length, 1);
});

test("retention refuses to remove the whole ledger", () => {
  const audit = auditFixture();
  assert.throws(
    () => retainAudit(audit, { before: "2030-01-01T00:00:00Z", policy: "policy.retention-30d" }),
    (err: unknown) => err instanceof AuditRecordError && /every event/.test(err.message),
  );
});
