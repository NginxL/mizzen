// acc-029-cross-repo-changes-6: a missing patch or a failed behavior check marks the whole change set unready.
import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyChangeSet } from "../../src/coordination/change-set.ts";
import { stageChangeSetProposals } from "../../src/edits/change-proposal.ts";
import { copy, fixtureChangeSet, fixtureProposals } from "../coordination-change-set-fixture.ts";

test("the three dependent proposals verify together only when every prerequisite is present and green", () => {
  const verification = verifyChangeSet({ changeSet: fixtureChangeSet(), proposals: fixtureProposals() });
  assert.equal(verification.ready, true);
  assert.deepEqual(verification.entries.map((row) => `${row.repository}:${row.state}`), ["product:verified", "sdk:verified", "docs:verified"]);
  assert.deepEqual(verification.problems, []);
});

test("a missing dependent patch blocks the set and every repository that needs it", () => {
  const verification = verifyChangeSet({
    changeSet: fixtureChangeSet(),
    proposals: fixtureProposals().filter((proposal) => proposal.repository.id !== "sdk"),
  });
  assert.equal(verification.ready, false);
  const sdk = verification.entries.find((row) => row.repository === "sdk")!;
  assert.equal(sdk.state, "blocked");
  assert.deepEqual(sdk.missing, ["sdk"]);
  assert.match(sdk.reason, /required/);
  const docs = verification.entries.find((row) => row.repository === "docs")!;
  assert.equal(docs.state, "blocked");
  assert.deepEqual(docs.missing, ["sdk"]);
  assert.equal(verification.entries.find((row) => row.repository === "product")!.state, "verified");
});

test("a failed behavior check fails its repository and marks the whole set unready", () => {
  const changeSet = copy(fixtureChangeSet());
  const sdk = changeSet.changes.find((change) => change.repository === "sdk")!;
  (sdk as unknown as { checks: { id: string; status: string }[] }).checks = [{ id: "sdk.build", status: "failed" }];

  const verification = verifyChangeSet({ changeSet, proposals: fixtureProposals() });
  assert.equal(verification.ready, false);
  const sdkRow = verification.entries.find((row) => row.repository === "sdk")!;
  assert.equal(sdkRow.state, "failed");
  assert.match(sdkRow.reason, /sdk\.build/);
  assert.equal(verification.entries.find((row) => row.repository === "docs")!.state, "blocked");
  assert.ok(verification.problems.some((problem) => problem.code === "cross-repo.acceptance-unproved" && problem.path === "/acceptance/1/check"));
});

test("a skipped check is not proof, and a stale proposal cannot verify against a new snapshot", () => {
  const skipped = copy(fixtureChangeSet());
  const docs = skipped.changes.find((change) => change.repository === "docs")!;
  (docs as unknown as { checks: { id: string; status: string }[] }).checks = [{ id: "docs.links", status: "skipped" }];
  const skippedResult = verifyChangeSet({ changeSet: skipped, proposals: fixtureProposals() });
  assert.equal(skippedResult.ready, false);
  assert.equal(skippedResult.entries.find((row) => row.repository === "docs")!.state, "blocked");
  assert.match(skippedResult.entries.find((row) => row.repository === "docs")!.reason, /did not run/);

  const proposals = fixtureProposals().map((proposal) =>
    proposal.repository.id === "product"
      ? { ...proposal, snapshot: "product-2" }
      : proposal,
  );
  const stale = verifyChangeSet({ changeSet: fixtureChangeSet(), proposals });
  assert.equal(stale.ready, false);
  assert.equal(stale.entries.find((row) => row.repository === "product")!.state, "blocked");
  assert.match(stale.entries.find((row) => row.repository === "product")!.reason, /replan/);
});

test("a failed atomic proposal cannot pass verification", () => {
  const input = copy(fixtureChangeSet());
  const sdk = input.changes.find((change) => change.repository === "sdk")!;
  (sdk as unknown as { patches: { file: string; before: string; after: string }[] }).patches = [
    ...sdk.patches,
    { file: "src/client.ts", before: "a\n", after: "b\n" },
  ];
  const proposals = stageChangeSetProposals(input).proposals;
  const verification = verifyChangeSet({ changeSet: input, proposals });
  assert.equal(verification.ready, false);
  assert.equal(verification.entries.find((row) => row.repository === "sdk")!.state, "failed");
});
