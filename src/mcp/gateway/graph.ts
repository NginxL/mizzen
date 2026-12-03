/**
 * The gateway's incremental dependency graph (#1844).
 *
 * A session pins the graph snapshot it read. When one file changes, the gateway rebuilds only the nodes that
 * change reaches, then keeps the earlier snapshot in `history`, so a session opened before the change can still
 * read the build it pinned. The snapshot hash is the serialized graph, so the changed graph and a clean build of
 * the same inputs have the same hash.
 */
import { createHash } from "node:crypto";
import {
  affectedNodes,
  serializeDependencyGraph,
  type DependencyGraph,
} from "../../pipeline/dependency-graph.ts";

/** One immutable graph a session can pin. */
export interface GatewayGraphSnapshot {
  /** Only version 1 exists. */
  readonly version: 1;
  /** SHA-256 over the graph's serialized nodes and edges. */
  readonly hash: string;
  readonly graph: DependencyGraph;
}

/** The current snapshot and every earlier one, newest first after the current. */
export interface GatewayGraph {
  readonly version: 1;
  readonly current: GatewayGraphSnapshot;
  /** Immutable prior snapshots, newest first, without duplicates. */
  readonly history: readonly GatewayGraphSnapshot[];
}

/** The result of applying one change. */
export interface GatewayGraphUpdate {
  readonly graph: GatewayGraph;
  /** The snapshot a session opened at `hash` reads, or `undefined` when the gateway never served it. */
  readonly prior?: GatewayGraphSnapshot | undefined;
  /** Node ids the change invalidated, sorted. */
  readonly affected: readonly string[];
}

/** A snapshot of one graph. The hash covers only the graph, never a clock or a path. */
export function gatewaySnapshot(graph: DependencyGraph): GatewayGraphSnapshot {
  const hash = createHash("sha256").update(`mizzen-gateway-graph\0${serializeDependencyGraph(graph)}`).digest("hex");
  return { version: 1, hash, graph };
}

/** A gateway graph whose current snapshot is `graph` and whose history is empty. */
export function gatewayGraph(graph: DependencyGraph): GatewayGraph {
  return { version: 1, current: gatewaySnapshot(graph), history: [] };
}

/**
 * Applies one file change: names the nodes it invalidates and records the new snapshot while keeping the old one.
 * `changed` values match node ids or source paths, exactly as {@link affectedNodes} reads them.
 */
export function updateGatewayGraph(
  prior: GatewayGraph,
  next: DependencyGraph,
  changed: readonly string[],
): GatewayGraphUpdate {
  const snapshot = gatewaySnapshot(next);
  const history = prior.current.hash === snapshot.hash ? prior.history : [prior.current, ...prior.history];
  return {
    graph: { version: 1, current: snapshot, history },
    prior: snapshotAt(prior, prior.current.hash),
    affected: affectedNodes(next, changed),
  };
}

/** The snapshot a session opened at `hash` may read, from the current one or its history. */
export function snapshotAt(graph: GatewayGraph, hash: string): GatewayGraphSnapshot | undefined {
  if (graph.current.hash === hash) return graph.current;
  return graph.history.find((snapshot) => snapshot.hash === hash);
}
