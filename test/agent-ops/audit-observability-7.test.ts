/** Issue #1860: local, machine-readable alerts for denial, failure, and budget breach. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AuditRecorder, auditAlerts, retainAudit } from "../../src/trace/audit.ts";
import { exportOtel } from "../../src/trace/otel.ts";
import { AUDIT_SNAPSHOT, AUDIT_TASK, auditFixture } from "../audit-fixture.ts";

/** A ledger with one allowed operation using the given measurements. */
function allowed(usage?: Record<string, number>) {
  const recorder = new AuditRecorder();
  recorder.append({
    task: AUDIT_TASK,
    action: "read",
    capability: "read",
    resource: "docs/install.md",
    repository: "velella-sh/mizzen",
    policy: "policy.read-public",
    snapshot: AUDIT_SNAPSHOT.id,
    outcome: "allowed",
    receipt: "read.receipt.json",
    ...(usage === undefined ? {} : { usage }),
  });
  return recorder.document();
}

test("a denial and a failure each produce a machine-readable alert", () => {
  const report = auditAlerts(auditFixture());
  assert.equal(report.status, "alert");
  assert.deepEqual(report.alerts.map((alert) => [alert.code, alert.sequence]), [
    ["policy.denied", 2],
    ["operation.failed", 3],
  ]);
  assert.match(report.alerts[0]!.message, /denied by policy\.execute-grant/);
  assert.equal(report.unknown.length, 0);
  assert.equal(report.events, 4);
});

test("a clean, fully measured ledger with no limit is ok", () => {
  const report = auditAlerts(allowed({ durationMs: 5, toolCalls: 1 }));
  assert.deepEqual(report, { status: "ok", alerts: [], unknown: [], events: 1 });
});

test("a budget breach is an alert, and the fixture total is checked by task", () => {
  const report = auditAlerts(auditFixture(), { maxDurationMs: 50, maxToolCalls: 100 });
  assert.equal(report.status, "alert");
  const budget = report.alerts.filter((alert) => alert.code.startsWith("budget."));
  assert.deepEqual(budget.map((alert) => [alert.code, alert.task, alert.sequence]), [
    ["budget.duration", AUDIT_TASK.id, null],
  ]);
  assert.match(budget[0]!.message, /77 ms exceeds the 50 ms budget/);
});

test("a budget whose measurement is unknown reports unknown, never recovery", () => {
  const report = auditAlerts(allowed({ toolCalls: 1 }), { maxDurationMs: 50 });
  assert.equal(report.status, "unknown");
  assert.deepEqual(report.unknown, [`usage.duration:${AUDIT_TASK.id}`]);
  assert.deepEqual(report.alerts, []);
});

test("a retained ledger cannot prove health from the events that remain", () => {
  const retained = retainAudit(auditFixture(), {
    before: "2026-03-01T10:03:00Z",
    policy: "policy.retention-30d",
  });
  const report = auditAlerts(retained.audit);
  assert.equal(report.status, "alert");
  assert.deepEqual(report.unknown, ["retention.removed"]);

  const clean = allowed({ durationMs: 5, toolCalls: 1 });
  const retainedClean = retainAudit(clean, { before: "2030-01-01T00:00:00Z", policy: "policy.retention-30d" });
  assert.equal(retainedClean.receipt, undefined);
  const disabled = auditAlerts(retainedClean.audit, {});
  assert.equal(disabled.status, "ok");
});

test("a disabled or unavailable export cannot turn an alert into a recovery", async () => {
  const audit = auditFixture();
  const exported = await exportOtel(audit, { enabled: false });
  assert.equal(exported.exported, false);
  const report = auditAlerts(audit);
  assert.equal(report.status, "alert");
  assert.equal(report.alerts.length, 2);
});
