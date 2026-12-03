// acc-029-cross-repo-changes-3: dependencies order verification and publication, and a cycle is reported before any edit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { orderChangeSet, parseChangeSet } from "../../src/coordination/change-set.ts";
import { copy, manifestInput } from "../coordination-change-set-fixture.ts";

test("the product, SDK, and docs are ordered so every prerequisite verifies first", () => {
  const order = orderChangeSet(parseChangeSet(manifestInput()).changeSet!);
  assert.deepEqual(order.order, ["product", "sdk", "docs"]);
  assert.deepEqual(order.blocked, []);
  assert.deepEqual(order.problems, []);
});

test("a cycle gets a positioned diagnostic and an independent repository stays eligible", () => {
  const input = copy(manifestInput());
  const repositories = input.repositories as Record<string, unknown>[];
  const changes = input.changes as Record<string, unknown>[];
  repositories.push({
    identity: { id: "tools", commit: "4".repeat(40), build: "d".repeat(64) },
    name: "Tools",
    path: "packages/tools",
    snapshot: "tools-1",
    classification: "public",
  });
  changes.push({
    repository: "tools",
    title: "Update the tools",
    scope: ["tools.md"],
    dependsOn: [],
    patches: [{ file: "tools.md", before: "old\n", after: "new\n" }],
    checks: [],
    evidence: [],
    diff: "",
  });
  changes.find((change) => change.repository === "product")!.dependsOn = ["docs"];

  const order = orderChangeSet(parseChangeSet(input).changeSet!);
  assert.deepEqual(order.order, ["tools"]);
  assert.deepEqual(order.blocked, ["docs", "product", "sdk"]);
  const problem = order.problems[0];
  assert.equal(problem?.code, "cross-repo.dependency-cycle");
  assert.match(problem!.path, /^\/changes\/\d+\/dependsOn\/\d+$/);
  assert.match(problem!.message, /product/);
  assert.match(problem!.message, /docs/);
});

test("a self-dependency is a cycle and removes only that repository from the order", () => {
  const input = copy(manifestInput());
  (input.changes as Record<string, unknown>[])[0]!.dependsOn = ["product"];
  const order = orderChangeSet(parseChangeSet(input).changeSet!);
  assert.deepEqual(order.order, []);
  assert.deepEqual(order.blocked, ["docs", "product", "sdk"]);
  assert.equal(order.problems[0]?.path, "/changes/0/dependsOn/0");
  assert.match(order.problems[0]!.message, /product.*product/);
});
