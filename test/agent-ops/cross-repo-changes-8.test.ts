// acc-029-cross-repo-changes-8: resume a partially failed change set from a healthy checkpoint without reapplying completed work.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChangeSetManifest, ChangeSetRepositoryState, ChangeSetRunState } from "../../src/contracts/change-set.ts";
import { changeSetIdOf, parseChangeSet, resumeChangeSet } from "../../src/coordination/change-set.ts";
import { copy, fixtureChangeSet, manifestInput } from "../coordination-change-set-fixture.ts";

/** A saved state with one row per repository, each overridable. */
function stateOf(
  changeSet: ChangeSetManifest,
  rows: readonly Partial<ChangeSetRepositoryState>[] = [],
): ChangeSetRunState {
  return {
    version: 1,
    changeSet: changeSetIdOf(changeSet),
    repositories: changeSet.repositories.map((repository, index) => ({
      repository: repository.identity.id,
      identity: repository.identity,
      snapshot: repository.snapshot,
      proposal: "pending" as const,
      verification: "pending" as const,
      applied: false,
      ...rows[index],
    })),
  };
}

test("a verified applied repository is skipped, while a failed one keeps its dependents blocked", () => {
  const changeSet = fixtureChangeSet();
  const state = stateOf(changeSet, [
    { proposal: "ready", verification: "verified", applied: true },
    { proposal: "failed", verification: "failed" },
    {},
  ]);

  const resumed = resumeChangeSet({ changeSet, state });
  assert.deepEqual(resumed.actions.map((row) => `${row.repository}:${row.action}`), ["product:skip", "sdk:blocked", "docs:blocked"]);
  assert.deepEqual(resumed.reapplied, []);
  assert.deepEqual(resumed.problems, []);
  assert.equal(resumed.state.repositories.find((row) => row.repository === "product")!.applied, true);
  assert.equal(resumed.state.repositories.find((row) => row.repository === "sdk")!.verification, "failed");
  assert.match(resumed.actions.find((row) => row.repository === "product")!.reason, /repeats no work/);
  assert.match(resumed.actions.find((row) => row.repository === "docs")!.reason, /sdk/);
});

test("a fully healthy saved set resumes with only skips and changes no applied state", () => {
  const changeSet = fixtureChangeSet();
  const state = stateOf(changeSet, [
    { proposal: "ready", verification: "verified", applied: true },
    { proposal: "ready", verification: "verified", applied: true },
    { proposal: "ready", verification: "verified", applied: true },
  ]);
  const resumed = resumeChangeSet({ changeSet, state });
  assert.deepEqual(resumed.actions.map((row) => row.action), ["skip", "skip", "skip"]);
  assert.deepEqual(resumed.state.repositories.map((row) => row.repository), ["docs", "product", "sdk"]);
  assert.ok(resumed.state.repositories.every((row) => row.proposal === "ready" && row.verification === "verified" && row.applied));
  assert.deepEqual(resumed.reapplied, []);
});

test("a ready proposal is verified, a pending one is proposed, and verified-but-unapplied work is not re-proposed", () => {
  const changeSet = fixtureChangeSet();
  const resumed = resumeChangeSet({
    changeSet,
    state: stateOf(changeSet, [
      { proposal: "ready", verification: "pending" },
      { proposal: "ready", verification: "blocked" },
      { proposal: "ready", verification: "verified", applied: false },
    ]),
  });
  assert.deepEqual(resumed.actions.map((row) => `${row.repository}:${row.action}`), ["product:verify", "sdk:verify", "docs:verify"]);
  assert.match(resumed.actions[0]!.reason, /no patch is staged again/);
  assert.match(resumed.actions[2]!.reason, /without re-proposing/);
});

test("a state from another change set is refused without an action", () => {
  const changeSet = fixtureChangeSet();
  const state = { ...stateOf(changeSet), changeSet: "another" };
  const resumed = resumeChangeSet({ changeSet, state });
  assert.deepEqual(resumed.actions, []);
  assert.equal(resumed.problems[0]?.code, "cross-repo.state-mismatch");
});

test("a moved repository restarts at propose, and a cycle blocks every repository before any work", () => {
  const changeSet = fixtureChangeSet();
  const stale = stateOf(changeSet, [{ identity: { ...changeSet.repositories[0]!.identity, commit: "9".repeat(40) } }]);
  const moved = resumeChangeSet({ changeSet, state: stale });
  assert.equal(moved.actions.find((row) => row.repository === "product")!.action, "propose");
  assert.match(moved.actions.find((row) => row.repository === "product")!.reason, /moved/);
  assert.equal(moved.state.repositories.find((row) => row.repository === "product")!.proposal, "pending");

  const cycleInput = copy(manifestInput());
  (cycleInput.changes as Record<string, unknown>[])[0]!.dependsOn = ["docs"];
  const cycle = parseChangeSet(cycleInput).changeSet!;
  const blocked = resumeChangeSet({ changeSet: cycle, state: stateOf(cycle) });
  assert.ok(blocked.actions.every((row) => row.action === "blocked"));
  assert.ok(blocked.actions.every((row) => /cycle/.test(row.reason)));
});
