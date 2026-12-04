/**
 * The versioned Decision Provenance Story (#1635, #1640, #1642): one shareable JSON document and HTML page that follows a
 * decision through its supersession chain, keeps each predecessor's source document, and shows the semantic diff that
 * replaced it.
 *
 * The story adds no second decision format. It reads the parsed records of `./decisions.ts`, so a status, a rationale, a
 * source, a link, an alternative, or a citation is the value that contract already read. A step is never invented: an id
 * named by `supersedes` that no record holds is an explicit `missing` step, and a record the caller may not read is an
 * explicit `withheld` step. Neither is filled in.
 *
 * `createDecisionProvenanceStory`, `decisionProvenanceStoryJson`, and `decisionProvenanceStoryHtml` live in
 * `../decisions/provenance.ts`; the contract types here are type-only and add no runtime export.
 */
import type {
  DecisionEvidence,
  DecisionLink,
  DecisionRecord,
  DecisionStatus,
} from "./decisions.ts";
import type { SourcePos } from "./source.ts";

/** The Decision Provenance Story format this release writes. Only 1 exists. */
export type DecisionProvenanceVersion = 1;

/** What a step in the timeline is: a record, an id with no record, or a record the caller may not read. */
export type DecisionProvenanceStepState = "present" | "missing" | "withheld";

/** The named source document sections a step publishes. */
export type DecisionProvenanceSectionName = "context" | "decision" | "rationale";

/** The part of a decision a semantic diff compares. */
export type DecisionProvenanceDiffField = "status" | "context" | "decision" | "rationale" | "alternative" | "link" | "evidence";

/** How one part of a decision changed from predecessor to successor. */
export type DecisionProvenanceDiffKind = "added" | "removed" | "changed";

/** One named section of the source document, with its exact text and span. */
export interface DecisionProvenanceSection {
  readonly name: DecisionProvenanceSectionName;
  /** The original text, or `[text withheld]` when the record is private. */
  readonly text: string;
  /** The exact source span, `path:line:column-endLine:endColumn`. */
  readonly span: string;
}

/** One rejected alternative as the story publishes it. */
export interface DecisionProvenanceAlternative {
  /** The alternative's name, from its heading. */
  readonly name: string;
  /** Why it was rejected, or `[reason withheld]` when the record is private; absent when none is written. */
  readonly rejectedBecause?: string;
  /** The span of the alternative's section. */
  readonly span: string;
}

/** One semantic difference from the predecessor to this step. */
export interface DecisionProvenanceDiff {
  readonly field: DecisionProvenanceDiffField;
  /** The section, alternative name, or stable `kind:id` the entry concerns; absent for a whole-field change. */
  readonly name?: string;
  readonly kind: DecisionProvenanceDiffKind;
  /** The predecessor's value; absent for `added`. */
  readonly before?: string;
  /** This step's value; absent for `removed`. */
  readonly after?: string;
  /** The predecessor value's span, when it is a text section or alternative. */
  readonly beforeSpan?: string;
  /** This step's value span, when it is a text section or alternative. */
  readonly afterSpan?: string;
}

/** One step in the linked timeline: a present record, an explicit missing id, or a withheld record. */
export interface DecisionProvenanceStep {
  /** The stable decision id. */
  readonly id: string;
  readonly state: DecisionProvenanceStepState;
  /** The record's title; absent for a missing or withheld step. */
  readonly title?: string;
  /** The record's lifecycle status; absent for a missing or withheld step. */
  readonly status?: DecisionStatus;
  /** The explicit `YYYY-MM-DD` day the decision was made; absent for a missing or withheld step. */
  readonly date?: string;
  /** The source value, or `[source withheld]`; absent for a missing or withheld step. */
  readonly source?: string;
  /** The record's span, `path:line:column-endLine:endColumn`; absent for a missing step. */
  readonly span?: string;
  /** The named source document sections, in context, decision, rationale order. */
  readonly sections: readonly DecisionProvenanceSection[];
  /** The rejected alternatives, sorted by name. */
  readonly alternatives: readonly DecisionProvenanceAlternative[];
  /** The stable ids the decision says it affects. */
  readonly links: readonly DecisionLink[];
  /** The source changes the decision cites. */
  readonly evidence: readonly DecisionEvidence[];
  /** Decisions this one replaces, by id. */
  readonly supersedes: readonly string[];
  /** Decisions that replace this one, by id. */
  readonly supersededBy: readonly string[];
  /** The predecessor the diff was taken against; absent when there is no predecessor or it is not readable. */
  readonly comparedTo?: string;
  /** The semantic differences from {@link comparedTo}, in a fixed field order. */
  readonly diff: readonly DecisionProvenanceDiff[];
  /** True when a private source, text, or rejection was replaced with its placeholder. */
  readonly redacted: boolean;
}

/** One reason the timeline could not include a step, positioned when the input gives a place. */
export interface DecisionProvenanceGap {
  /** The decision id that is missing or withheld. */
  readonly id: string;
  readonly state: "missing" | "withheld";
  /** Stable identifier, `decision-provenance.missing` or `decision-provenance.withheld`. */
  readonly code: string;
  /** What is wrong, in one sentence. Never quotes a private value. */
  readonly message: string;
  /** The span of the record that names the gap, when the caller may read it. */
  readonly pos?: SourcePos;
}

/** The public story: deterministic JSON or one HTML page. */
export interface DecisionProvenanceStory {
  readonly version: DecisionProvenanceVersion;
  readonly format: "mizzen-decision-provenance-story";
  /** The decision id the caller asked to trace. */
  readonly decision: string;
  /** True exactly when every step is a present record. */
  readonly complete: boolean;
  /** The connected supersession chain, oldest first, then forward from the requested decision. */
  readonly steps: readonly DecisionProvenanceStep[];
  /** Every missing or withheld step, in timeline order. */
  readonly gaps: readonly DecisionProvenanceGap[];
  /** How many steps were withheld because the caller may not read the record. */
  readonly withheld: number;
}

/** What a caller hands in: the id to trace, the parsed records, and the audiences the caller may read. */
export interface DecisionProvenanceInput {
  /** `DECISION_PROVENANCE_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** The decision id to trace. */
  readonly decision: string;
  /** Every parsed record the story may read, including predecessors and successors. */
  readonly records: readonly DecisionRecord[];
  /** Audiences the caller may read; without it, a record with an audience is withheld. */
  readonly allow?: readonly string[];
}

/** One reason the story refused an input, positioned when the input gives a place. */
export interface DecisionProvenanceProblem {
  /** JSON Pointer to the offending value, such as `/records/0`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `decision-provenance.duplicate-record`. */
  readonly code: string;
  /** What is wrong and what to supply instead, in one sentence. */
  readonly message: string;
  /** The exact input span the problem concerns, when one is valid. */
  readonly pos?: SourcePos;
}

/** The result of building: the story only when the input passed, otherwise every problem found. */
export interface DecisionProvenanceResult {
  readonly story?: DecisionProvenanceStory;
  readonly problems: readonly DecisionProvenanceProblem[];
}
