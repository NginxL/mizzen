/**
 * The versioned Source-guided Documentation Tour (#1643): one public JSON document and one HTML tour that links a
 * documentation page to the exact source span it explains, in code, data, tests, or decisions.
 *
 * Every stop is bound to the snapshot its span was read at. A stop recorded at another snapshot is `stale`, so a
 * reader sees the reference that no longer matches the current tree instead of a location that is quietly wrong. Only
 * stop ids the input marks public appear; a withheld stop leaves a count behind, never its title, page, or span.
 *
 * `createSourceTour`, `sourceTourJson`, and `sourceTourHtml` live in `../graph/tour.ts`; the contract types here are
 * type-only and add no runtime export.
 */
import type { SourcePos } from "./source.ts";

/** The Source-guided Documentation Tour format this release writes. Only 1 exists. */
export type SourceTourVersion = 1;

/** The kind of source a stop points at: the documentation page narrates one of these. */
export type SourceTourStopKind = "code" | "data" | "test" | "decision" | "doc";

/** What a public stop's snapshot binding lets a reader conclude. */
export type SourceTourStopStatus = "current" | "stale";

/** One source span a stop points at, bound to the snapshot it was read at. */
export interface SourceTourSource {
  /** `code`, `data`, `test`, `decision`, or `doc`. */
  readonly kind: SourceTourStopKind;
  /** The exact span inside the source file; its `file` is the repository-relative path. */
  readonly span: SourcePos;
  /** The snapshot id the span was read at, non-empty. */
  readonly snapshot: string;
  /** The exported symbol, for a code stop. */
  readonly symbol?: string;
  /** The collection record id, for a data stop. */
  readonly record?: string;
  /** The decision id, for a decision stop. */
  readonly decision?: string;
}

/** One stop as the caller writes it: the page a reader is on and the source it narrates. */
export interface SourceTourStopInput {
  /** Stable id, unique in one input, such as `install-code`. */
  readonly id: string;
  /** The stop's heading, published only when the id is public. */
  readonly title: string;
  /** The public page the stop belongs to: a repository-relative path or a credential-free `https:` URL. */
  readonly page: string;
  readonly source: SourceTourSource;
}

/** Everything a caller hands to the tour: the current snapshot, the stop ids a public artifact may name, and the stops. */
export interface SourceTourInput {
  /** `SOURCE_TOUR_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** The current snapshot id every stop is compared against, non-empty. */
  readonly snapshot: string;
  /** The stop ids a public artifact may name; every other stop is withheld. */
  readonly public: readonly string[];
  /** Every stop the tour knows, public or withheld. */
  readonly stops: readonly SourceTourStopInput[];
}

/** One public stop in the tour, with its stable link and derived status. */
export interface SourceTourStop {
  readonly id: string;
  readonly title: string;
  readonly page: string;
  /** The source span, unchanged from the input. */
  readonly source: SourceTourSource;
  /** `current` exactly when the source snapshot matches the input snapshot. */
  readonly status: SourceTourStopStatus;
  /** The stable fragment, `stop-<id>`, that names this stop across snapshots. */
  readonly anchor: string;
  /** The stable link to the stop on its public page: `<page>#stop-<id>`. */
  readonly link: string;
  /** The link to the source span: `<span.file>#L<span.line>`. */
  readonly sourceLink: string;
  /** The vocabulary's sentence explaining the status. */
  readonly reason: string;
}

/** The public tour: deterministic JSON or one HTML page. */
export interface SourceTourReport {
  /** `SOURCE_TOUR_VERSION`; this release writes only 1. */
  readonly version: 1;
  readonly format: "mizzen-source-guided-tour";
  /** The current snapshot every stop was compared against. */
  readonly snapshot: string;
  /** Public stops, sorted by id. */
  readonly stops: readonly SourceTourStop[];
  /** Public stops recorded at the current snapshot. */
  readonly current: number;
  /** Public stops recorded at another snapshot. */
  readonly stale: number;
  /** How many stops were left out because their ids are not public. */
  readonly withheld: number;
}

/** One reason the tour refused an input, positioned when the input gives a place. */
export interface SourceTourProblem {
  /** JSON Pointer to the offending value, such as `/stops/0/span`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `source-tour.duplicate-stop`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
  /** The exact input span the problem concerns, when one is valid. */
  readonly pos?: SourcePos;
}

/** The result of building: the report only when every input value passed. */
export interface SourceTourResult {
  readonly report?: SourceTourReport;
  readonly problems: readonly SourceTourProblem[];
}
