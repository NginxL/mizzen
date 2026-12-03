/** Issue #1856: audit query filters, and JSON and Markdown agreeing on order and privacy. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AuditRecorder, auditJson, auditMarkdown, parseAudit, queryAudit } from "../../src/trace/audit.ts";
import { AUDIT_SECRET, auditFixture } from "../audit-fixture.ts";

const audit = auditFixture();

test("actor filters match the agent or the identity it acted for", () => {
  assert.deepEqual(queryAudit(audit, { actor: "agent-writer" }).map((event) => event.sequence), [0, 1, 2, 3]);
  assert.deepEqual(queryAudit(audit, { actor: "person-armin" }).map((event) => event.sequence), [0, 1, 2, 3]);
  assert.deepEqual(queryAudit(audit, { actor: "someone-else" }), []);
});

test("task, repository, outcome, and time filters narrow the ledger", () => {
  assert.equal(queryAudit(audit, { task: "Publish the install guide" }).length, 4);
  assert.equal(queryAudit(audit, { task: "publish" }).length, 4);
  assert.equal(queryAudit(audit, { task: "unrelated" }).length, 0);
  assert.equal(queryAudit(audit, { repository: "velella-sh/mizzen" }).length, 4);
  assert.equal(queryAudit(audit, { repository: "someone/else" }).length, 0);
  assert.deepEqual(queryAudit(audit, { outcome: "denied" }).map((event) => event.sequence), [2]);
  assert.deepEqual(queryAudit(audit, { outcome: "failed" }).map((event) => event.sequence), [3]);
  assert.deepEqual(
    queryAudit(audit, { since: "2026-03-01T10:01:00Z", until: "2026-03-01T10:02:00Z" }).map((event) => event.sequence),
    [1, 2],
  );
  assert.deepEqual(queryAudit(audit, { until: "2026-02-28T00:00:00Z" }), []);
});

test("JSON and Markdown list the same authorized records in the same order", () => {
  const events = queryAudit(audit, { actor: "person-armin" });
  const json = JSON.parse(auditJson(events)) as readonly { readonly sequence: number }[];
  const markdown = auditMarkdown(events);
  const rows = [...markdown.matchAll(/^\| (\d+) \|/gm)].map((match) => Number(match[1]));
  assert.deepEqual(json.map((event) => event.sequence), [0, 1, 2, 3]);
  assert.deepEqual(rows, [0, 1, 2, 3]);
  assert.equal(auditJson(events).includes(AUDIT_SECRET), false);
  assert.equal(markdown.includes(AUDIT_SECRET), false);
  assert.match(markdown, /person\/person-armin/);
  assert.match(markdown, /denied/);
});

test("an exported ledger keeps the same query order after parsing", () => {
  const parsed = parseAudit(audit);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(
    queryAudit(parsed.audit!, { outcome: "allowed" }).map((event) => event.sequence),
    [0, 1],
  );
});

test("a Markdown cell escapes a backslash before a pipe", () => {
  const recorder = new AuditRecorder();
  recorder.append({
    task: { id: "2".repeat(64), goal: "Check escaping" },
    actor: { agent: "agent\\writer", client: "cli|1.0" },
    action: "read",
    capability: "read",
    policy: "policy.read-public",
    snapshot: "a".repeat(64),
    outcome: "allowed",
  });
  const markdown = auditMarkdown(recorder.document().events);
  assert.equal(markdown.includes("agent\\\\writer"), true);
  assert.equal(markdown.includes("cli\\|1.0"), true);
});
