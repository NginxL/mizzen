// acc-029-editorial-workflow-4: approval applies the required count, role, and scope, and rejects author self-approval and unauthorized identities
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EditorialEntry } from "../../src/contracts/index.ts";
import {
  approvalSummary,
  editorialSnapshot,
  recordApproval,
  resolveEditorialPolicy,
  editorialScopeFor,
  transition,
} from "../../src/editorial/index.ts";
import { editorialEntry } from "./editorial-fixture.ts";

const SNAPSHOT = editorialSnapshot("Install the package.\n");
const POLICY = resolveEditorialPolicy({
  default: { owner: "docs", required: 1, roles: ["reviewer"] },
  rules: [{ path: "guide/security", reviewers: ["grace"], required: 2, roles: ["security-reviewer"] }],
});

/** A page in review with its resolved scope and content snapshot. */
function scenario(overrides: Partial<EditorialEntry> = {}) {
  const entry = editorialEntry({ page: "guide/security/keys.md", state: "in-review", ...overrides });
  const scope = editorialScopeFor(POLICY, entry.page, entry);
  return { entry, scope, context: { ...scope, author: "ada", snapshot: SNAPSHOT } };
}

test("the author and the owner cannot approve their own page", () => {
  const { entry, scope, context } = scenario({ owner: "linus" });
  for (const actor of ["linus", "ada"]) {
    const refused = recordApproval(entry, context, {
      actor,
      roles: ["security-reviewer"],
      at: "2026-01-02",
      decision: "approved",
      snapshot: SNAPSHOT,
    });
    assert.equal(refused.diagnostics[0]?.id, "editorial.approval-identity");
    assert.match(refused.diagnostics[0]?.message ?? "", /cannot approve their own page/);
    assert.equal(refused.entry, entry);
  }
  assert.equal(recordApproval(entry, scope, {
    actor: "grace",
    roles: ["security-reviewer"],
    at: "2026-01-02",
    decision: "approved",
    snapshot: SNAPSHOT,
  }).entry.state, "in-review", "one of two required approvals does not approve the page");
});

test("an identity outside the required reviewers or without a required role is refused", () => {
  const { entry, context } = scenario();
  const outsider = recordApproval(entry, context, {
    actor: "linus",
    roles: ["security-reviewer"],
    at: "2026-01-02",
    decision: "approved",
    snapshot: SNAPSHOT,
  });
  assert.equal(outsider.diagnostics[0]?.id, "editorial.approval-identity");
  assert.match(outsider.diagnostics[0]?.message ?? "", /required reviewers/);

  const wrongRole = recordApproval(entry, context, {
    actor: "grace",
    roles: ["reviewer"],
    at: "2026-01-02",
    decision: "approved",
    snapshot: SNAPSHOT,
  });
  assert.equal(wrongRole.diagnostics[0]?.id, "editorial.approval-identity");
  assert.match(wrongRole.diagnostics[0]?.message ?? "", /security-reviewer/);
  assert.equal(wrongRole.entry.state, "in-review");

  const rightRole = recordApproval(entry, context, {
    actor: "grace",
    roles: ["security-reviewer"],
    at: "2026-01-02",
    decision: "approved",
    snapshot: SNAPSHOT,
  });
  assert.deepEqual(rightRole.diagnostics, []);
  assert.equal(rightRole.entry.state, "in-review");
});

test("an approval covers only the snapshot it reviewed, and the required count gates the transition", () => {
  const { entry, context } = scenario();
  const stale = recordApproval(entry, context, {
    actor: "grace",
    roles: ["security-reviewer"],
    at: "2026-01-02",
    decision: "approved",
    snapshot: editorialSnapshot("Older text.\n"),
  });
  assert.equal(stale.diagnostics[0]?.id, "editorial.approval-identity");
  assert.match(stale.diagnostics[0]?.message ?? "", /other content/);
  assert.equal(stale.entry, entry);

  const noSnapshot = recordApproval(entry, context, {
    actor: "grace",
    roles: ["security-reviewer"],
    at: "2026-01-02",
    decision: "approved",
  });
  assert.equal(noSnapshot.diagnostics[0]?.id, "editorial.approval-snapshot");

  const moved = transition(
    entry,
    { to: "approved", actor: "grace", at: "2026-01-02", snapshot: SNAPSHOT },
    { approval: { ...context, reviewers: ["grace"] } },
  );
  assert.equal(moved.diagnostics[0]?.id, "editorial.approval-required");
  assert.equal(moved.entry, entry);

  const approved = transition(
    { ...entry, approvals: [{ actor: "grace", roles: ["security-reviewer"], at: "2026-01-02", decision: "approved", snapshot: SNAPSHOT }] },
    { to: "approved", actor: "grace", at: "2026-01-02", snapshot: SNAPSHOT },
    { approval: { ...context, reviewers: ["grace"], required: 1 } },
  );
  assert.deepEqual(approved.diagnostics, []);
  assert.equal(approved.entry.state, "approved");
  assert.equal(approvalSummary(approved.entry, { ...context, reviewers: ["grace"], required: 1 }, SNAPSHOT).satisfied, true);
});
