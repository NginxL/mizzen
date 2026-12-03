// acc-029-cross-repo-changes-9: a moved base snapshot invalidates the old diff, verification, and every dependent proposal.
import assert from "node:assert/strict";
import { test } from "node:test";
import { invalidateChangeSet, verifyChangeSet } from "../../src/coordination/change-set.ts";
import { copy, fixtureChangeSet, fixtureProposals } from "../coordination-change-set-fixture.ts";

test("a changed pinned commit invalidates that repository and its dependents, while an independent proposal stays valid", () => {
  const changeSet = copy(fixtureChangeSet());
  const proposals = fixtureProposals();
  const sdk = changeSet.repositories.find((repository) => repository.identity.id === "sdk")!;
  (sdk as unknown as { identity: { commit: string } }).identity.commit = "9".repeat(40);

  const result = invalidateChangeSet({ changeSet, proposals });
  assert.deepEqual(result.invalidated, ["docs", "sdk"]);
  assert.deepEqual(result.valid.map((proposal) => proposal.repository.id), ["product"]);
  assert.deepEqual(result.stale.map((row) => row.repository), ["sdk"]);
  const problem = result.problems.find((row) => row.code === "cross-repo.snapshot-changed")!;
  assert.equal(problem.path, "/repositories/1/identity/commit");
  assert.match(problem.message, /replanned/);

  const verification = verifyChangeSet({ changeSet, proposals });
  assert.equal(verification.ready, false);
  assert.equal(verification.entries.find((row) => row.repository === "sdk")!.state, "blocked");
  assert.match(verification.entries.find((row) => row.repository === "sdk")!.reason, /replan/);
  assert.equal(verification.entries.find((row) => row.repository === "product")!.state, "verified");
});

test("a changed build or snapshot is reported at its own field, and an unknown old repository is refused", () => {
  const changeSet = copy(fixtureChangeSet());
  const proposals = fixtureProposals();
  const sdk = changeSet.repositories.find((repository) => repository.identity.id === "sdk")!;
  (sdk as unknown as { identity: { build: string } }).identity.build = "e".repeat(64);
  const docs = changeSet.repositories.find((repository) => repository.identity.id === "docs")!;
  (docs as unknown as { snapshot: string }).snapshot = "docs-2";

  const result = invalidateChangeSet({ changeSet, proposals });
  assert.deepEqual(result.problems.map((problem) => problem.path), ["/repositories/1/identity/build", "/repositories/2/snapshot"]);
  assert.deepEqual(result.invalidated, ["docs", "sdk"]);

  const ghost = { ...proposals[0]!, repository: { id: "ghost", commit: "1".repeat(40), build: "a".repeat(64) } };
  const unknown = invalidateChangeSet({ changeSet, proposals: [...proposals, ghost] });
  assert.ok(unknown.invalidated.includes("ghost"));
  assert.ok(unknown.problems.some((problem) => problem.code === "cross-repo.repository-unknown"));
});
