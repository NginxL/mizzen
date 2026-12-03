// acc-029-cross-repo-changes-1: an ambiguous repository or a missing snapshot is refused before work starts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseChangeSet } from "../../src/coordination/change-set.ts";
import { copy, manifestInput } from "../coordination-change-set-fixture.ts";

test("a valid manifest carries the goal, repositories, snapshots, dependency edges, policy, and acceptance", () => {
  const result = parseChangeSet(manifestInput());
  assert.deepEqual(result.problems, []);
  const changeSet = result.changeSet!;
  assert.equal(changeSet.version, 1);
  assert.match(changeSet.goal, /Greeting/);
  assert.deepEqual(changeSet.repositories.map((row) => row.identity.id), ["product", "sdk", "docs"]);
  assert.deepEqual(changeSet.repositories.map((row) => row.snapshot), ["product-1", "sdk-1", "docs-1"]);
  assert.deepEqual(changeSet.changes.find((row) => row.repository === "docs")?.dependsOn, ["sdk"]);
  assert.deepEqual(changeSet.policy, { clearance: "internal", approval: "host" });
  assert.deepEqual(changeSet.acceptance.map((row) => row.id), ["api", "sdk", "docs"]);
});

test("a duplicate repository id is ambiguous and is refused at the colliding row", () => {
  const input = copy(manifestInput());
  (input.repositories as Record<string, unknown>[])[1]!.identity = { id: "product", commit: "2".repeat(40), build: "b".repeat(64) };
  const result = parseChangeSet(input);
  assert.equal(result.changeSet, undefined);
  const problem = result.problems.find((row) => row.code === "cross-repo.duplicate-repository");
  assert.ok(problem);
  assert.equal(problem.path, "/repositories/1/identity/id");
  assert.match(problem.message, /product/);
});

test("two repositories may share a display name and a folder, because only the id identifies them", () => {
  const input = copy(manifestInput());
  const repositories = input.repositories as Record<string, unknown>[];
  repositories[1]!.name = repositories[0]!.name;
  repositories[1]!.path = repositories[0]!.path;
  assert.deepEqual(parseChangeSet(input).problems, []);
});

test("a missing snapshot is refused before work starts, with the repository row that needs it", () => {
  const input = copy(manifestInput());
  delete (input.repositories as Record<string, unknown>[])[2]!.snapshot;
  const result = parseChangeSet(input);
  assert.equal(result.changeSet, undefined);
  const problem = result.problems.find((row) => row.code === "cross-repo.missing-snapshot");
  assert.equal(problem?.path, "/repositories/2/snapshot");
  assert.match(problem!.message, /snapshot/);
});

test("a repository without a change, an unknown repository, and a duplicate change are all refused", () => {
  const missing = copy(manifestInput());
  (missing.changes as unknown[]).pop();
  assert.ok(parseChangeSet(missing).problems.some((row) => row.code === "cross-repo.missing-change"));

  const unknown = copy(manifestInput());
  (unknown.changes as Record<string, unknown>[])[0]!.repository = "ghost";
  assert.ok(parseChangeSet(unknown).problems.some((row) => row.code === "cross-repo.unknown-repository"));

  const duplicate = copy(manifestInput());
  (duplicate.changes as Record<string, unknown>[])[1]!.repository = "product";
  assert.ok(parseChangeSet(duplicate).problems.some((row) => row.code === "cross-repo.duplicate-change"));
});

test("a manifest without acceptance criteria or with a policy that bypasses the host is refused", () => {
  const noAcceptance = copy(manifestInput());
  noAcceptance.acceptance = [];
  assert.ok(parseChangeSet(noAcceptance).problems.some((row) => row.code === "cross-repo.missing-acceptance"));

  const noHost = copy(manifestInput());
  (noHost.policy as Record<string, unknown>).approval = "self";
  const problem = parseChangeSet(noHost).problems.find((row) => row.code === "cross-repo.invalid-policy");
  assert.equal(problem?.path, "/policy/approval");
});
