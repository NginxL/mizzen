// acc-029-scale-reliability-2: one changed file invalidates only what depends on it, the result equals a clean build, and a session still reads its prior snapshot.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  gatewayGraph,
  snapshotAt,
  updateGatewayGraph,
} from "../../src/mcp/gateway/graph.ts";
import type { DependencyGraph } from "../../src/pipeline/dependency-graph.ts";

/** A small graph: two pages, one share the include, and one output for each. */
const before: DependencyGraph = {
  nodes: [
    { id: "file:a.md", kind: "page", path: "a.md" },
    { id: "file:b.md", kind: "page", path: "b.md" },
    { id: "file:theme.css", kind: "asset", path: "theme.css" },
    { id: "output:/a/", kind: "output", path: "/a/" },
    { id: "output:/b/", kind: "output", path: "/b/" },
  ],
  edges: [
    { from: "output:/a/", to: "file:a.md" },
    { from: "output:/a/", to: "file:theme.css" },
    { from: "output:/b/", to: "file:b.md" },
  ],
};

/** The same graph after a new include joined `a.md`'s output. */
const after: DependencyGraph = {
  nodes: [...before.nodes, { id: "file:extra.md", kind: "include", path: "extra.md" }],
  edges: [...before.edges, { from: "output:/a/", to: "file:extra.md" }],
};

test("a clean build and an incremental update name the same snapshot", () => {
  const first = gatewayGraph(before);
  const updated = updateGatewayGraph(first, after, ["a.md", "theme.css"]).graph;
  assert.equal(updated.current.hash, gatewayGraph(after).current.hash);
  assert.deepEqual(updated.current.graph, gatewayGraph(after).current.graph);
});

test("only the dependents of the changed file are invalidated", () => {
  const update = updateGatewayGraph(gatewayGraph(before), after, ["a.md"]);
  assert.deepEqual(update.affected, ["output:/a/"]);
  assert.deepEqual(updateGraphIds(before, ["theme.css"]), ["output:/a/"]);
  assert.deepEqual(updateGraphIds(before, ["b.md"]), ["output:/b/"]);
});

test("an earlier session reads the snapshot it pinned after the change", () => {
  const first = gatewayGraph(before);
  const updated = updateGatewayGraph(first, after, ["a.md"]);
  assert.equal(updated.graph.history.length, 1);
  assert.deepEqual(snapshotAt(updated.graph, first.current.hash), first.current);
  assert.deepEqual(updated.prior, first.current);
  assert.equal(updated.graph.history[0]!.hash, first.current.hash);
  assert.equal(snapshotAt(updated.graph, updated.graph.current.hash), updated.graph.current);
  assert.equal(snapshotAt(updated.graph, "0".repeat(64)), undefined);
});

test("the same change twice keeps one history entry", () => {
  const first = gatewayGraph(before);
  const once = updateGatewayGraph(first, before, ["a.md"]).graph;
  const twice = updateGatewayGraph(once, before, ["a.md"]).graph;
  assert.equal(twice.current.hash, first.current.hash);
  assert.deepEqual(twice.history, []);
});

function updateGraphIds(graph: DependencyGraph, changed: readonly string[]): readonly string[] {
  return updateGatewayGraph(gatewayGraph(graph), graph, changed).affected;
}
