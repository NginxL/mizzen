/**
 * The versioned public Change Impact Story (#1644, #1647, #1652): one shareable JSON document and HTML page that traces
 * a controlled change to the pages, sections, symbols, records, and consumers it reaches.
 *
 * The story does not invent impact. A public impact node exists only where a declared prediction and a recorded
 * observation name the same `kind` and `target`, and the node carries the observation's changed source span. A
 * prediction with no recorded observation is listed as `unmatched`; a recorded observation with no declared prediction
 * is listed as a `difference`. Both are visible instead of being silently dropped.
 *
 * Evidence is read by the versioned evidence vocabulary: a node is `confirmed` only when at least one cited evidence
 * record is `verified` for the change's target snapshot. A stale, missing, unknown, or invalid record leaves the node
 * `unverified`. The story adds no second evidence format.
 *
 * `createChangeImpactStory`, `changeImpactStoryJson`, and `changeImpactStoryHtml` live in
 * `../propagation/impact-story.ts`; `impactObservationsOf` lives in `../diff/impact.ts`. The contract types here are
 * type-only and add no runtime export.
 */
import type { ChangeEnvelope } from "./edit-transaction.ts";
import type { EvidenceEntryInput, EvidenceState } from "./evidence.ts";
import type { SourcePos } from "./source.ts";

/** The Change Impact Story format this release writes. Only 1 exists. */
export type ChangeImpactStoryVersion = 1;

/** What a declarable or observed impact is about. */
export type ChangeImpactKind = "page" | "section" | "symbol" | "record" | "consumer";

/** How the observed output changed. */
export type ChangeImpactChange = "added" | "removed" | "changed" | "moved";

/** Whether cited evidence proves a matched impact. */
export type ChangeImpactStatus = "confirmed" | "unverified";

/** One changed range of lines in a repository-relative file, 1-based and inclusive. */
export interface ChangeImpactSpan {
  /** The changed file, relative to the repository root, with forward slashes. */
  readonly file: string;
  /** The first changed line. */
  readonly startLine: number;
  /** The last changed line; never before `startLine`. */
  readonly endLine: number;
}

/**
 * One expected impact. `target` is the reference a reader can point at: a page source path, a block id, an exported
 * symbol name, a record id, or a consumer id. `evidence` names ids the change envelope declares.
 */
export interface ChangeImpactPrediction {
  /** Stable id, unique in one input; the public selection and the fixture refer to it. */
  readonly id: string;
  readonly kind: ChangeImpactKind;
  readonly target: string;
  /** Why this target is expected to change, in one sentence. */
  readonly reason: string;
  /** Envelope evidence ids that back the prediction; at least one. */
  readonly evidence: readonly string[];
}

/** One recorded build or propagation entry that names a changed target. */
export interface ChangeImpactObservation {
  readonly kind: ChangeImpactKind;
  readonly target: string;
  readonly change: ChangeImpactChange;
  /** The changed source span, when the recorded diff entry carries one. */
  readonly span?: ChangeImpactSpan;
}

/** One evidence record as the public story shows it. */
export interface ChangeImpactCitation {
  /** The cited evidence id. */
  readonly id: string;
  /** The versioned evidence state: `verified`, `stale`, `missing`, `unknown`, or `invalid`. */
  readonly state: EvidenceState;
  /** True only for a `verified` record; the one state that confirms a node. */
  readonly resolved: boolean;
  /** The vocabulary's sentence explaining the state. */
  readonly reason: string;
  /** The credential-free `https:` origin the evidence names; absent when it is not public. */
  readonly source?: string;
}

/** One public impact: a prediction and a recorded observation of the same kind and target. */
export interface ChangeImpactNode {
  readonly kind: ChangeImpactKind;
  readonly target: string;
  /** `confirmed` exactly when at least one cited evidence record is verified. */
  readonly status: ChangeImpactStatus;
  /** The prediction's reason the target changed. */
  readonly reason: string;
  /** The evidence the prediction cites, sorted by id. */
  readonly evidence: readonly ChangeImpactCitation[];
  readonly change: ChangeImpactChange;
  /** The recorded observation's changed span, when it has one. */
  readonly span?: ChangeImpactSpan;
}

/** One public prediction that no recorded observation named. */
export interface ChangeImpactUnmatched {
  /** The prediction id. */
  readonly prediction: string;
  readonly kind: ChangeImpactKind;
  readonly target: string;
  /** The prediction's reason, kept so a reader can judge the miss. */
  readonly reason: string;
  /** The evidence the prediction cites, sorted by id. */
  readonly evidence: readonly ChangeImpactCitation[];
}

/** One recorded observation that no public prediction named. */
export interface ChangeImpactDifference {
  readonly kind: ChangeImpactKind;
  readonly target: string;
  readonly change: ChangeImpactChange;
  /** `The recorded output names this target and no public prediction does.` */
  readonly reason: string;
  readonly span?: ChangeImpactSpan;
}

/** The public counts the story publishes. */
export interface ChangeImpactCounts {
  /** How many predictions are public. */
  readonly predictions: number;
  /** Public matched impacts whose evidence is verified. */
  readonly confirmed: number;
  /** Public matched impacts whose evidence is not verified. */
  readonly unverified: number;
  /** Public predictions no observation named. */
  readonly unmatched: number;
  /** Observations no public prediction named. */
  readonly differences: number;
  /** How many recorded observations the input carries. */
  readonly observed: number;
  /** Predictions left out because their ids are not public. */
  readonly withheld: number;
}

/** The public story: deterministic JSON or one HTML page. */
export interface ChangeImpactStory {
  /** `CHANGE_IMPACT_STORY_VERSION`; this release writes only 1. */
  readonly version: 1;
  readonly format: "mizzen-change-impact-story";
  /** The change the story traces, by envelope, source, and the two snapshot ids. */
  readonly change: {
    readonly id: string;
    readonly source: ChangeEnvelope["source"];
    readonly base: string;
    readonly target: string;
  };
  readonly counts: ChangeImpactCounts;
  /** Matched public impacts, sorted by kind then target. */
  readonly impacts: readonly ChangeImpactNode[];
  /** Public predictions with no observation, sorted by prediction id. */
  readonly unmatched: readonly ChangeImpactUnmatched[];
  /** Observations with no public prediction, sorted by kind, target, then change. */
  readonly differences: readonly ChangeImpactDifference[];
}

/**
 * Everything a caller hands to the story: the parsed change, the fixed evidence day, the prediction ids a public
 * artifact may name, the predictions, the recorded observations, and the evidence the predictions cite.
 */
export interface ChangeImpactStoryInput {
  /** `CHANGE_IMPACT_STORY_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** The parsed, already-validated ChangeEnvelope the story traces. */
  readonly change: ChangeEnvelope;
  /** The fixed `YYYY-MM-DD` day evidence is read on; the clock is never read. */
  readonly asOf: string;
  /** Whole days an evidence entry stays fresh; zero or more. */
  readonly maxAgeDays: number;
  /** The prediction ids a public artifact may name; every other prediction is withheld. */
  readonly public: readonly string[];
  /** Every expected impact, public or withheld. */
  readonly predictions: readonly ChangeImpactPrediction[];
  /** Every recorded build or propagation entry. */
  readonly observations: readonly ChangeImpactObservation[];
  /** Every evidence entry a prediction may cite. */
  readonly evidence: readonly EvidenceEntryInput[];
}

/** One reason the story refused an input, positioned when the input gives a place. */
export interface ChangeImpactStoryProblem {
  /** JSON Pointer to the offending value, such as `/predictions/0/target`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `change-impact-story.out-of-scope`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
  /** The exact input span the problem concerns, when one is valid. */
  readonly pos?: SourcePos;
}

/** The result of building: the story only when every input value passed. */
export interface ChangeImpactStoryResult {
  readonly story?: ChangeImpactStory;
  readonly problems: readonly ChangeImpactStoryProblem[];
}
