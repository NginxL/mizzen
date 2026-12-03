// acc-029-cross-repo-changes-7: a reviewable pull-request proposal per repository, with creation and merge left to an approved host.
import assert from "node:assert/strict";
import { test } from "node:test";
import { planChangeSetPullRequests, verifyChangeSet } from "../../src/coordination/change-set.ts";
import { copy, fixtureChangeSet, fixtureProposals } from "../coordination-change-set-fixture.ts";

test("every verified repository gets a linked proposal with title, scope, evidence, and dependency references", () => {
  const changeSet = fixtureChangeSet();
  const verification = verifyChangeSet({ changeSet, proposals: fixtureProposals() });
  const plans = planChangeSetPullRequests({ changeSet, verification });

  assert.equal(plans.ready, true);
  assert.deepEqual(plans.plans.map((plan) => plan.repository), ["docs", "product", "sdk"]);
  assert.deepEqual(plans.plans.map((plan) => plan.title), [
    "Document the Greeting return type",
    "Return a Greeting object from greet",
    "Consume the Greeting object in the SDK",
  ]);
  const sdk = plans.plans.find((plan) => plan.repository === "sdk")!;
  assert.deepEqual(sdk.dependsOn, ["product"]);
  assert.deepEqual(sdk.scope, ["src/client.ts"]);
  assert.deepEqual(sdk.base, { id: "sdk", commit: "2".repeat(40), build: "b".repeat(64) });
  assert.equal(sdk.snapshot, "sdk-1");
  assert.equal(sdk.status, "ready");

  const docs = plans.plans.find((plan) => plan.repository === "docs")!;
  assert.deepEqual(docs.dependsOn, ["sdk"]);
  assert.deepEqual(docs.evidence.map((link) => link.id), ["product-api", "sdk-api"]);
  assert.deepEqual(docs.withheld, ["customer-sample"]);
});

test("the fixture creates no pull request or merge; both remain approved host actions", () => {
  const plans = planChangeSetPullRequests({
    changeSet: fixtureChangeSet(),
    verification: verifyChangeSet({ changeSet: fixtureChangeSet(), proposals: fixtureProposals() }),
  });
  for (const plan of plans.plans) {
    assert.deepEqual(plan.create, { action: "pull-request", requires: "approval", executed: false });
    assert.deepEqual(plan.merge, { action: "merge", requires: "approval", executed: false });
  }
});

test("an unready set still yields plans, but the affected repository and the whole set are blocked", () => {
  const changeSet = copy(fixtureChangeSet());
  const docs = changeSet.changes.find((change) => change.repository === "docs")!;
  (docs as unknown as { checks: { id: string; status: string }[] }).checks = [{ id: "docs.links", status: "failed" }];
  const verification = verifyChangeSet({ changeSet, proposals: fixtureProposals() });
  const plans = planChangeSetPullRequests({ changeSet, verification });
  assert.equal(plans.ready, false);
  assert.equal(plans.plans.find((plan) => plan.repository === "docs")!.status, "blocked");
  assert.equal(plans.plans.find((plan) => plan.repository === "product")!.status, "ready");
  assert.ok(plans.problems.some((problem) => problem.code === "cross-repo.acceptance-unproved"));
});
