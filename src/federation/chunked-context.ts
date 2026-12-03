/**
 * Bounded chunks of a multi-repository change set (#1848).
 *
 * A large change set is read one chunk at a time instead of materializing every repository's context at once. Each
 * chunk is a valid manifest slice, so {@link buildChangeSetContexts} still applies the same clearance and evidence
 * rules. Chunks are sorted by repository id and emitted in that order, which is the order a whole manifest produces.
 */
import type { ChangeSetManifest, ChangeSetRepositoryContext } from "../contracts/change-set.ts";
import { byCodePoint } from "./contract.ts";
import { buildChangeSetContexts } from "./repository-context.ts";

/** How many repositories one chunk holds unless a caller asks for another size. */
export const DEFAULT_CONTEXT_CHUNK = 8;

/** One bounded slice of a manifest, in stable order. */
export interface ChangeSetChunk {
  /** Zero-based position. */
  readonly index: number;
  /** The manifest slice this chunk builds from; the evidence and policy are shared. */
  readonly manifest: ChangeSetManifest;
}

/** One bounded slice of built repository contexts, in stable order. */
export interface RepositoryContextChunk {
  readonly index: number;
  readonly contexts: readonly ChangeSetRepositoryContext[];
}

/** Splits a manifest into chunks of at most `size` changes, sorted by repository id. */
export function* changeSetChunks(changeSet: ChangeSetManifest, size = DEFAULT_CONTEXT_CHUNK): Generator<ChangeSetChunk> {
  if (!Number.isInteger(size) || size < 1) throw new RangeError("A context chunk needs a positive whole number of changes.");
  const changes = [...changeSet.changes].sort((a, b) => byCodePoint(a.repository, b.repository));
  for (let start = 0, index = 0; start < changes.length; start += size, index += 1) {
    yield { index, manifest: { ...changeSet, changes: changes.slice(start, start + size) } };
  }
}

/** Builds one chunk's contexts at a time, so a caller never holds every repository's context in memory. */
export function* repositoryContextChunks(
  changeSet: ChangeSetManifest,
  size = DEFAULT_CONTEXT_CHUNK,
): Generator<RepositoryContextChunk> {
  for (const chunk of changeSetChunks(changeSet, size)) {
    yield { index: chunk.index, contexts: buildChangeSetContexts(chunk.manifest).contexts };
  }
}
