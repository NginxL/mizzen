/** Issue #1838: the audit event schema, its first fixture, and its default privacy. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAudit } from "../../src/trace/audit.ts";
import { AUDIT_SECRET, auditCopy, auditFixture } from "../audit-fixture.ts";

test("the audit fixture parses to the same stable form", () => {
  const audit = auditFixture();
  const parsed = parseAudit(audit);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.audit, audit);
  assert.deepEqual(parseAudit(audit), parsed);
});

test("an event carries exactly the versioned schema fields", () => {
  const audit = auditFixture();
  assert.deepEqual(Object.keys(audit.events[0]!).sort(), [
    "action",
    "actor",
    "at",
    "capability",
    "delegator",
    "hash",
    "outcome",
    "policy",
    "previous",
    "reason",
    "receipt",
    "repository",
    "resource",
    "sequence",
    "session",
    "snapshot",
    "task",
    "usage",
    "version",
  ]);
  assert.equal(audit.events[0]!.version, 1);
  assert.equal(audit.events[0]!.previous, null);
  assert.match(audit.events[0]!.hash, /^[0-9a-f]{64}$/);
  assert.equal(audit.events[1]!.previous, audit.events[0]!.hash);
  assert.match(audit.id, /^[0-9a-f]{64}$/);
});

test("a synthetic secret never lands in the ledger", () => {
  const audit = auditFixture();
  assert.equal(JSON.stringify(audit).includes(AUDIT_SECRET), false);
  assert.match(audit.events[0]!.reason ?? "", /\[redacted-credential\]/);
});

test("a prompt body has no field and is refused as an unknown key", () => {
  const value = auditCopy();
  value.events[0].prompt = "a private prompt";
  const problems = parseAudit(value).problems;
  assert.deepEqual(problems.map(({ path, code }) => ({ path, code })), [
    { path: "/events/0/prompt", code: "audit.unknown-key" },
  ]);
  assert.match(problems[0]!.message, /task/);
});
