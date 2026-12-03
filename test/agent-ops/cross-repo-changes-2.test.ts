// acc-029-cross-repo-changes-2: each change is bound to a repository id, commit, and build hash, so equal names stay separate.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sameRepositoryIdentity } from "../../src/contracts/source.ts";
import { parseChangeSet } from "../../src/coordination/change-set.ts";
import { stageChangeSetProposals } from "../../src/edits/change-proposal.ts";

interface IdentityFixture {
  readonly version: 1;
  readonly repositories: readonly Record<string, unknown>[];
  readonly changes: readonly { readonly repository: string; readonly title: string; readonly file: string; readonly before: string; readonly after: string }[];
}

const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/cross-repo-changes/identities/identities.json", import.meta.url), "utf8"),
) as IdentityFixture;

/** The fixture as a manifest; staging it never runs an edit. */
function manifest() {
  return {
    version: 1,
    goal: "Change two same-named APIs",
    repositories: fixture.repositories,
    changes: fixture.changes.map((change) => ({
      repository: change.repository,
      title: change.title,
      scope: [change.file],
      dependsOn: [],
      patches: [{ file: change.file, before: change.before, after: change.after }],
      checks: [],
      evidence: [],
      diff: `--- a/${change.file}\n+++ b/${change.file}\n`,
    })),
    evidence: [],
    policy: { clearance: "public", approval: "host" },
    acceptance: [{ id: "both", statement: "Both proposals are staged." }],
  };
}

test("two repositories with the same file name and display name keep separate identities", () => {
  const result = parseChangeSet(manifest());
  assert.deepEqual(result.problems, []);
  const [one, two] = result.changeSet!.repositories;
  assert.equal(one!.name, two!.name);
  assert.equal(one!.path, two!.path);
  assert.notEqual(one!.identity.id, two!.identity.id);
  assert.notEqual(one!.identity.commit, two!.identity.commit);
  assert.notEqual(one!.identity.build, two!.identity.build);
  assert.equal(sameRepositoryIdentity(one!.identity, two!.identity), false);
  assert.equal(sameRepositoryIdentity(one!.identity, { ...one!.identity, commit: "3".repeat(40) }), false);
  assert.equal(sameRepositoryIdentity(one!.identity, { ...one!.identity }), true);
});

test("the pinned fixture commits map to their own change without running an edit", () => {
  const changeSet = parseChangeSet(manifest()).changeSet!;
  const staged = stageChangeSetProposals(changeSet);
  assert.deepEqual(staged.problems, []);
  assert.deepEqual(
    staged.proposals.map((proposal) => ({ repository: proposal.repository.id, commit: proposal.repository.commit, build: proposal.repository.build, snapshot: proposal.snapshot })),
    [
      { repository: "app-one", commit: "1".repeat(40), build: "a".repeat(64), snapshot: "snapshot-one" },
      { repository: "app-two", commit: "2".repeat(40), build: "b".repeat(64), snapshot: "snapshot-two" },
    ],
  );
  assert.notEqual(staged.proposals[0]!.id, staged.proposals[1]!.id);
});
