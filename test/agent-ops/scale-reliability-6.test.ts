// acc-029-scale-reliability-6: manifests and repository contexts are consumed in bounded chunks that keep the logical order of a whole build.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChangeSetManifest } from "../../src/contracts/change-set.ts";
import { changeSetChunks, repositoryContextChunks } from "../../src/federation/chunked-context.ts";
import { buildChangeSetContexts } from "../../src/federation/repository-context.ts";
import { copy, fixtureChangeSet } from "../coordination-change-set-fixture.ts";

/** A manifest with `count` repositories, each with one change, in a deliberately shuffled order. */
function many(count: number): ChangeSetManifest {
  const base = copy(fixtureChangeSet());
  const repositories = Array.from({ length: count }, (_, index) => ({
    identity: { id: `repo-${index}`, commit: "1".repeat(40), build: "a".repeat(64) },
    name: `Repository ${index}`,
    path: `packages/repo-${index}`,
    snapshot: `repo-${index}-1`,
    classification: "public" as const,
  }));
  const changes = Array.from({ length: count }, (_, index) => ({
    repository: `repo-${index}`,
    title: `Change ${index}`,
    scope: ["file.md"],
    dependsOn: [],
    patches: [],
    checks: [],
    evidence: [],
    diff: "",
  }));
  return { ...base, repositories, changes: changes.reverse() };
}

test("chunks are bounded and keep the manifest's sorted repository order", () => {
  const chunks = [...changeSetChunks(many(10), 3)];
  assert.deepEqual(chunks.map((chunk) => chunk.index), [0, 1, 2, 3]);
  assert.deepEqual(chunks.map((chunk) => chunk.manifest.changes.length), [3, 3, 3, 1]);
  assert.deepEqual(
    chunks.flatMap((chunk) => chunk.manifest.changes.map((change) => change.repository)),
    Array.from({ length: 10 }, (_, index) => `repo-${index}`),
    "a whole manifest is repo-0 through repo-9, whatever order the input listed",
  );
  assert.throws(() => [...changeSetChunks(many(1), 0)], RangeError);
});

test("a chunk matches the same slice of a whole manifest, including withheld evidence", () => {
  const manifest = fixtureChangeSet();
  const whole = buildChangeSetContexts(manifest).contexts;
  const built = [...repositoryContextChunks(manifest, 2)].flatMap((chunk) => chunk.contexts);
  assert.deepEqual(built, whole);
  assert.equal(JSON.stringify(built).includes("fixtures/customer.json"), false);
});

test("the chunk count does not grow the manifest held at once", () => {
  const manifest = many(50);
  const chunks = [...repositoryContextChunks(manifest, 7)];
  assert.equal(chunks.length, 8);
  assert.ok(chunks.every((chunk) => chunk.contexts.length <= 7));
  const order = chunks.flatMap((chunk) => chunk.contexts.map((context) => context.repository));
  assert.deepEqual(order, [...order].sort());
  assert.equal(new Set(order).size, 50);
});
