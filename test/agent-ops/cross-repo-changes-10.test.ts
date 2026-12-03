// acc-029-cross-repo-changes: the three-repository API change is proposed and verified as a linked set.
// acc-029-cross-repo-changes-10: a failed behavior check in one repository marks the whole set unready.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runCrossRepoDemo } from "../../src/coordination/change-set-demo.ts";

const fixture = JSON.parse(
  readFileSync(new URL("../../fixtures/coordination/cross-repo-three.json", import.meta.url), "utf8"),
) as unknown;

test("the installed product, SDK, and docs fixtures produce three linked verified proposals", () => {
  const demo = runCrossRepoDemo();
  assert.deepEqual(demo, fixture);
  assert.deepEqual(demo.order, ["product", "sdk", "docs"]);
  assert.deepEqual(demo.proposals.map((proposal) => `${proposal.repository}:${proposal.status}`), [
    "docs:ready",
    "product:ready",
    "sdk:ready",
  ]);
  assert.deepEqual(
    demo.plans.map((plan) => `${plan.repository}:${plan.status}:${plan.dependsOn.join(",")}`),
    ["docs:ready:sdk", "product:ready:", "sdk:ready:product"],
  );
  assert.ok(demo.plans.every((plan) => plan.createExecuted === false && plan.mergeExecuted === false));
  assert.deepEqual(demo.verification, {
    ready: true,
    entries: [
      { repository: "product", state: "verified" },
      { repository: "sdk", state: "verified" },
      { repository: "docs", state: "verified" },
    ],
  });
  assert.deepEqual(demo.contexts.find((context) => context.repository === "docs")?.omitted, ["customer-sample"]);
});

test("one failed docs behavior check marks the three-repository set unready", () => {
  const demo = runCrossRepoDemo();
  assert.equal(demo.failure.check, "docs.links");
  assert.equal(demo.failure.repository, "docs");
  assert.equal(demo.failure.state, "failed");
  assert.equal(demo.failure.ready, false);
  assert.match(demo.failure.reason, /docs\.links/);
  assert.deepEqual(runCrossRepoDemo(), runCrossRepoDemo());
});
