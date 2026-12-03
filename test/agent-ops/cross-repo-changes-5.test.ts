// acc-029-cross-repo-changes-5: each repository is one atomic proposal; a failure leaves its sources intact and is visible from the others.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stageChangeSetProposals } from "../../src/edits/change-proposal.ts";
import { hashSource } from "../../src/edits/patch.ts";
import { copy, fixtureChangeSet } from "../coordination-change-set-fixture.ts";

test("three ready proposals carry their own files, hashes, and every repository's status", () => {
  const changeSet = fixtureChangeSet();
  const before = JSON.stringify(changeSet);
  const result = stageChangeSetProposals(changeSet);

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.proposals.map((proposal) => proposal.repository.id), ["docs", "product", "sdk"]);
  for (const proposal of result.proposals) {
    assert.equal(proposal.status, "ready");
    assert.deepEqual(proposal.related.map((row) => row.repository), ["docs", "product", "sdk"]);
    assert.ok(proposal.related.every((row) => row.status === "ready"));
    for (const file of proposal.files) {
      const patch = changeSet.changes.find((change) => change.repository === proposal.repository.id)!.patches.find((row) => row.file === file.file)!;
      assert.equal(file.beforeHash, hashSource(patch.before));
      assert.equal(file.afterHash, hashSource(patch.after));
    }
  }
  assert.equal(JSON.stringify(changeSet), before, "staging never mutates the manifest");
});

test("a failed proposal applies none of its files, leaves sources intact, and exposes the failure to the others", () => {
  const input = copy(fixtureChangeSet()) as ReturnType<typeof fixtureChangeSet>;
  const sdk = input.changes.find((change) => change.repository === "sdk")!;
  const mutable = sdk as unknown as { patches: { file: string; before: string; after: string }[] };
  mutable.patches = [...mutable.patches, { file: "src/client.ts", before: "one\n", after: "two\n" }];

  const before = JSON.stringify(input);
  const result = stageChangeSetProposals(input);
  const failed = result.proposals.find((proposal) => proposal.repository.id === "sdk")!;
  assert.equal(failed.status, "failed");
  assert.deepEqual(failed.files, []);
  assert.deepEqual(failed.problems.map((problem) => problem.code), ["cross-repo.patch-conflict"]);
  assert.equal(failed.problems[0]!.path, "/changes/1/patches/1/file");
  assert.match(failed.problems[0]!.message, /atomic/);

  assert.equal(result.proposals.find((proposal) => proposal.repository.id === "product")!.status, "ready");
  assert.equal(result.proposals.find((proposal) => proposal.repository.id === "docs")!.status, "ready");
  assert.deepEqual(
    result.proposals.find((proposal) => proposal.repository.id === "product")!.related.map((row) => row.status),
    ["ready", "ready", "failed"],
  );
  assert.equal(JSON.stringify(input), before, "a failed proposal leaves every source untouched");
  assert.equal(failed.diff.includes("--- a/src/client.ts"), true);
});
