/**
 * The build-diff adapter for the Change Impact Story (#1647): `impactObservationsOf(diff)` turns a `SiteDiff` into the
 * recorded observations a story compares against. A page, a block with an id, and a record become one observation
 * each, with the changed side's line range where the diff records one. Blocks without an id cannot be predicted
 * stably and stay covered by their page observation.
 *
 * The adapter reads the report only: no clock, no file, no environment. The output is sorted by kind, target, change,
 * and span so two runs over the same diff give the same list.
 */
import type { ChangeImpactChange, ChangeImpactObservation, ChangeImpactSpan } from "../contracts/change-impact-story.ts";
import type { Block, PageRef } from "./types.ts";
import type { SiteDiff } from "./types.ts";

/** Sorts by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The observation key the story matches on. */
function keyOf(observation: ChangeImpactObservation): string {
  return `${observation.kind}\u0000${observation.target}`;
}

/** The changed side's span as a line range, when the diff records one. */
function spanOf(span: { readonly path: string; readonly range: { readonly start: number; readonly end: number } } | undefined): ChangeImpactSpan | undefined {
  return span === undefined ? undefined : { file: span.path, startLine: span.range.start, endLine: span.range.end };
}

/** How a changed block reads as an observed change. */
function changeOf(kind: Block["kind"]): ChangeImpactChange {
  if (kind === "added") return "added";
  if (kind === "removed") return "removed";
  if (kind === "moved" || kind === "moved-edited") return "moved";
  return "changed";
}

/** Compares two observations in the story's stable order; kind and target are unique in the output. */
function compare(a: ChangeImpactObservation, b: ChangeImpactObservation): number {
  return byCodePoint(a.kind, b.kind) || byCodePoint(a.target, b.target);
}

/** One page observation for a page that appeared, disappeared, moved, or changed. */
function pageObservation(page: PageRef, change: ChangeImpactChange): ChangeImpactObservation {
  return { kind: "page", target: page.source, change };
}

/** The recorded observations of one site diff, sorted and de-duplicated by kind and target. */
export function impactObservationsOf(diff: SiteDiff): ChangeImpactObservation[] {
  const observations = new Map<string, ChangeImpactObservation>();
  const add = (observation: ChangeImpactObservation): void => {
    const key = keyOf(observation);
    if (!observations.has(key)) observations.set(key, observation);
  };

  for (const page of diff.pages.changed) {
    add(pageObservation(page, "changed"));
    for (const block of page.blocks) {
      if (block.id === null) continue;
      const span = spanOf(block.after ?? block.before);
      add({ kind: "section", target: block.id, change: changeOf(block.kind), ...(span === undefined ? {} : { span }) });
    }
  }
  for (const page of diff.pages.moved) add({ kind: "page", target: page.source, change: "moved" });
  for (const page of diff.pages.added) add(pageObservation(page, "added"));
  for (const page of diff.pages.removed) add(pageObservation(page, "removed"));
  for (const collection of diff.records) {
    for (const record of collection.added) add({ kind: "record", target: record.id, change: "added" });
    for (const record of collection.removed) add({ kind: "record", target: record.id, change: "removed" });
    for (const record of collection.changed) add({ kind: "record", target: record.id, change: "changed" });
  }

  return [...observations.values()].sort(compare);
}
