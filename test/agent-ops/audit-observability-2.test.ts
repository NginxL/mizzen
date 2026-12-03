/** Issue #1852: every operation is linked to its task, session, actor, and delegated identity. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AuditRecorder, attributionOf } from "../../src/trace/audit.ts";
import {
  AUDIT_ACTOR,
  AUDIT_DELEGATOR,
  AUDIT_SNAPSHOT,
  AUDIT_TASK,
  auditFixture,
} from "../audit-fixture.ts";

test("four kinds of operation are bound to the task, session, and snapshot", () => {
  const audit = auditFixture();
  assert.deepEqual(audit.events.map((event) => event.action), [
    "read",
    "propose-edit",
    "execute",
    "propose-publish",
  ]);
  for (const event of audit.events) {
    assert.deepEqual(event.task, AUDIT_TASK);
    assert.equal(event.session, "session-install");
    assert.equal(event.snapshot, AUDIT_SNAPSHOT.id);
  }
});

test("the direct actor and the delegated identity are distinct", () => {
  const audit = auditFixture();
  const first = attributionOf(audit.events[0]!);
  assert.equal(first.action, "read");
  assert.deepEqual(first.actor, AUDIT_ACTOR);
  assert.deepEqual(first.delegator, AUDIT_DELEGATOR);
  assert.notEqual(first.actor?.agent, first.delegator?.id);
  assert.deepEqual(first.task, AUDIT_TASK);
  assert.equal(first.session, "session-install");
});

test("an unattributed build says so instead of guessing an identity", () => {
  const recorder = new AuditRecorder();
  const event = recorder.append({
    task: AUDIT_TASK,
    action: "read",
    capability: "read",
    resource: "docs/install.md",
    policy: "policy.read-public",
    snapshot: AUDIT_SNAPSHOT.id,
    outcome: "allowed",
  });
  const attribution = attributionOf(event);
  assert.equal(attribution.actor, null);
  assert.equal(attribution.delegator, null);
  assert.equal(attribution.session, null);
  assert.deepEqual(recorder.document().events[0]!.task, AUDIT_TASK);
});
