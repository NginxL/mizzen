// acc-029-editorial-workflow-2: owner and reviewer rules resolve by source scope from configuration, and a missing required reviewer leaves the page unapproved
import assert from "node:assert/strict";
import { test } from "node:test";
import type { EditorialEntry } from "../../src/contracts/index.ts";
import {
  approvalSummary,
  editorialPolicyValue,
  editorialScopeFor,
  editorialSnapshot,
  policyFor,
  recordApproval,
  resolveEditorialPolicy,
} from "../../src/editorial/index.ts";
import { editorialEntry } from "./editorial-fixture.ts";

const POLICY = {
  html: true,
  default: { owner: "docs", reviewers: ["grace"], required: 1, roles: ["reviewer"] },
  rules: [
    { path: "guide", owner: "docs-guide" },
    { path: "guide/security", owner: "security", reviewers: ["linus"], required: 2, roles: ["security-reviewer"] },
    { path: "guide/**", owner: "later-wins" },
  ],
};

const SNAPSHOT = editorialSnapshot("Install the package.\n");

test("the default scope and the most specific path rule resolve owner, reviewers, count, and roles", () => {
  const resolved = resolveEditorialPolicy(POLICY);
  assert.deepEqual(resolved.diagnostics, []);

  const security = policyFor(resolved, "guide/security/keys.md");
  assert.deepEqual(security, {
    owner: "security",
    reviewers: ["linus"],
    required: 2,
    roles: ["security-reviewer"],
    html: true,
    path: "guide/security",
  });

  const guide = policyFor(resolved, "guide/install.md");
  assert.equal(guide.owner, "later-wins", "a later rule at the same path overrides an earlier one");
  assert.equal(guide.required, 1);

  const other = policyFor(resolved, "reference/cli.md");
  assert.deepEqual(
    { owner: other.owner, reviewers: other.reviewers, required: other.required, path: other.path },
    { owner: "docs", reviewers: ["grace"], required: 1, path: null },
  );

  assert.equal(editorialPolicyValue({ "editorial-policy": POLICY }), POLICY);
  assert.equal(editorialPolicyValue({ editorialPolicy: POLICY }), POLICY);
});

test("a page may name its owner and add reviewers but never lower the required count or roles", () => {
  const resolved = resolveEditorialPolicy(POLICY);
  const scope = editorialScopeFor(resolved, "guide/security/keys.md", {
    owner: "ada",
    reviewers: ["grace"],
  });
  assert.equal(scope.owner, "ada");
  assert.deepEqual(scope.reviewers, ["linus", "grace"]);
  assert.equal(scope.required, 2);
  assert.deepEqual(scope.roles, ["security-reviewer"]);
});

test("invalid policy input is reported and never becomes a weaker rule", () => {
  const resolved = resolveEditorialPolicy({
    default: { owner: 7, reviewers: "grace", required: 0, roles: ["reviewer", "reviewer"] },
    rules: [
      { path: "/absolute", owner: "x" },
      { path: "ok", required: "two" },
      { owner: "no-path" },
    ],
  });
  assert.deepEqual(resolved.rules.map((rule) => rule.path), []);
  assert.equal(resolved.default.required, 1);
  assert.deepEqual(resolved.default.reviewers, []);
  assert.deepEqual(resolved.default.roles, []);
  assert.ok(resolved.diagnostics.some((problem) => problem.code === "editorial-policy.invalid-default"));
  assert.deepEqual(
    resolved.diagnostics.filter((problem) => problem.code === "editorial-policy.invalid-rule").map((problem) => problem.rule),
    [1, 2, 3],
  );

  assert.equal(resolveEditorialPolicy("nope").diagnostics[0]?.code, "editorial-policy.invalid");
  assert.equal(resolveEditorialPolicy({ rules: "nope" }).diagnostics[0]?.code, "editorial-policy.invalid-rules");
});

test("a missing required reviewer leaves the page unapproved and its state intact", () => {
  const resolved = resolveEditorialPolicy(POLICY);
  const scope = editorialScopeFor(resolved, "guide/security/keys.md");
  let entry: EditorialEntry = editorialEntry({ page: "guide/security/keys.md", state: "in-review" });

  const first = recordApproval(
    entry,
    scope,
    { actor: "linus", roles: ["security-reviewer"], at: "2026-01-02", decision: "approved", snapshot: SNAPSHOT },
  );
  assert.deepEqual(first.diagnostics, []);
  entry = first.entry;
  assert.equal(entry.state, "in-review", "one approval does not satisfy a two-reviewer scope");
  assert.deepEqual(approvalSummary(entry, scope, SNAPSHOT), {
    count: 1,
    required: 2,
    satisfied: false,
    approvals: [{ actor: "linus", roles: ["security-reviewer"], at: "2026-01-02", decision: "approved", snapshot: SNAPSHOT }],
  });

  const outsider = recordApproval(
    entry,
    scope,
    { actor: "ada", roles: ["security-reviewer"], at: "2026-01-03", decision: "approved", snapshot: SNAPSHOT },
  );
  assert.equal(outsider.diagnostics[0]?.id, "editorial.approval-identity");
  assert.match(outsider.diagnostics[0]?.message ?? "", /required reviewers/);
  assert.equal(outsider.entry.state, "in-review");

  const second = recordApproval(
    entry,
    { ...scope, reviewers: ["linus", "grace"] },
    { actor: "grace", roles: ["security-reviewer"], at: "2026-01-03", decision: "approved", snapshot: SNAPSHOT },
  );
  assert.deepEqual(second.diagnostics, []);
  assert.equal(second.entry.state, "approved");
});
