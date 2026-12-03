/** Issue #1858: duration and resource use per task, with unknown measurements left unknown. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AuditRecorder, auditUsage } from "../../src/trace/audit.ts";
import { AUDIT_SNAPSHOT, AUDIT_TASK, auditFixture } from "../audit-fixture.ts";

test("the fixture's totals agree with its events and receipts", () => {
  const usage = auditUsage(auditFixture());
  assert.equal(usage.tasks.length, 1);
  const task = usage.tasks[0]!;
  assert.equal(task.task, AUDIT_TASK.id);
  assert.equal(task.operations, 4);
  assert.equal(task.receipts, 2);
  assert.equal(task.durationMs, 12 + 25 + 0 + 40);
  assert.equal(task.inputTokens, 400);
  assert.equal(task.outputTokens, 80);
  assert.equal(task.toolCalls, 3);
  assert.equal(task.cpuMs, 20);
  assert.equal(task.memoryBytes, 4096);
  assert.deepEqual(
    { ...usage.total },
    {
      durationMs: 77,
      inputTokens: 400,
      outputTokens: 80,
      toolCalls: 3,
      cpuMs: 20,
      memoryBytes: 4096,
      operations: 4,
      receipts: 2,
    },
  );
});

test("a missing measurement is unknown, never zero", () => {
  const recorder = new AuditRecorder();
  const base = {
    task: AUDIT_TASK,
    action: "execute" as const,
    capability: "execute" as const,
    policy: "policy.execute-grant",
    snapshot: AUDIT_SNAPSHOT.id,
  };
  recorder.append({
    ...base,
    resource: "runner/doctor",
    outcome: "allowed",
    receipt: "doctor.proof.json",
    usage: { durationMs: 10, toolCalls: 1 },
  });
  recorder.append({ ...base, resource: "runner/lint", outcome: "skipped" });
  const other = { id: "1".repeat(64), goal: "Lint the guide" };
  recorder.append({
    ...base,
    task: other,
    resource: "runner/lint",
    outcome: "allowed",
    usage: { durationMs: 5 },
  });

  const usage = auditUsage(recorder.document());
  assert.deepEqual(usage.tasks.map((row) => row.task), [AUDIT_TASK.id, other.id]);
  const first = usage.tasks[0]!;
  assert.equal(first.durationMs, null);
  assert.equal(first.toolCalls, null);
  assert.equal(first.operations, 2);
  assert.equal(first.receipts, 1);
  assert.equal(usage.tasks[1]!.durationMs, 5);
  assert.equal(usage.tasks[1]!.inputTokens, null);
  assert.equal(usage.total.durationMs, null);
  assert.equal(usage.total.toolCalls, null);
  assert.equal(usage.total.operations, 3);
});
