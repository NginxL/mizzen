/**
 * The versioned Citation Quality Lab (#1649): one public report that scores externally supplied answers against
 * snapshot-bound block evidence, with block citations and explicit unknowns.
 *
 * A claim is `supported` only when every citation resolves to a block recorded at the report snapshot and the quoted
 * text occurs in that block. A stale, missing, or unmatched citation makes the claim `invalid`, so a plausible
 * sentence never raises the score. A claim with no citation is `uncited`, and one with a stated unknown is `unknown`;
 * neither counts as supported. Only answer ids the input marks public appear; a withheld answer leaves a count behind,
 * never its question, claims, or citations.
 *
 * `createCitationQualityReport`, `citationQualityJson`, and `citationQualityHtml` live in
 * `../evals/citation-quality.ts`; the contract types here are type-only and add no runtime export.
 */
import type { SourcePos } from "./source.ts";

/** The Citation Quality Lab format this release writes. Only 1 exists. */
export type CitationQualityVersion = 1;

/** What one claim's citations and explicit unknown let a reader conclude. */
export type CitationQualityClaimStatus = "supported" | "uncited" | "unknown" | "invalid";

/** Where a cited block stands relative to the snapshot the report is read at. */
export type CitationQualityCitationState = "verified" | "stale" | "missing";

/** One block of evidence, with the exact span it was read from and the snapshot that binds it. */
export interface CitationQualityBlockInput {
  /** Stable id, unique in one input, such as `b-install`. */
  readonly id: string;
  /** The snapshot id the block text was read at, non-empty. */
  readonly snapshot: string;
  /** The exact block position inside the source file, relative to the repository root. */
  readonly source: SourcePos;
  /** The block text a citation quotes; an empty quote is refused, not resolved. */
  readonly text: string;
}

/** One citation an answer makes: a block id and the exact text it quotes from that block. */
export interface CitationQualityCitationInput {
  /** The id of a block the input declares. */
  readonly block: string;
  /** A non-empty excerpt a reader can find in the block text. */
  readonly quote: string;
}

/** One claim of an answer, with its position, its citations, or the unknown it states instead. */
export interface CitationQualityClaimInput {
  /** Stable id, unique inside one answer. */
  readonly id: string;
  /** The sentence the answer asserts. */
  readonly text: string;
  /** The exact place the claim appears in the supplied answer. */
  readonly source: SourcePos;
  /** The blocks the claim cites; empty when the claim is uncited or explicitly unknown. */
  readonly citations: readonly CitationQualityCitationInput[];
  /** Why the answer cannot settle this claim; refused together with a citation. */
  readonly unknown?: string;
}

/** One externally supplied answer, as a fake provider returns it. */
export interface CitationQualityAnswerInput {
  /** Stable id, unique in one input, such as `answer-install`. */
  readonly id: string;
  /** The question the answer responds to. */
  readonly question: string;
  /** Every claim the answer makes. */
  readonly claims: readonly CitationQualityClaimInput[];
}

/** Everything a caller hands to the lab: the snapshot, the public answer ids, the blocks, and the answers. */
export interface CitationQualityInput {
  /** `CITATION_QUALITY_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** The snapshot id every block is compared against, non-empty. */
  readonly snapshot: string;
  /** The answer ids a public artifact may name; every other answer is withheld. */
  readonly public: readonly string[];
  /** Every block a claim may cite. */
  readonly blocks: readonly CitationQualityBlockInput[];
  /** Every answer the evaluator scores, public or withheld. */
  readonly answers: readonly CitationQualityAnswerInput[];
}

/** One citation as the public report shows it, with the state and reason that decided whether it resolved. */
export interface CitationQualityCitation {
  readonly block: string;
  readonly quote: string;
  /** `verified` when the block is recorded at the report snapshot, `stale` otherwise, or `missing`. */
  readonly state: CitationQualityCitationState;
  /** True only for a `verified` block whose text contains the quote; the one state that supports a claim. */
  readonly resolved: boolean;
  /** A sentence explaining the state and whether the quote was found. */
  readonly reason: string;
}

/** One public claim with its status and every citation's resolution. */
export interface CitationQualityClaim {
  readonly id: string;
  readonly text: string;
  readonly source: SourcePos;
  readonly status: CitationQualityClaimStatus;
  /** Citations sorted by block then quote. */
  readonly citations: readonly CitationQualityCitation[];
  /** The stated unknown, present exactly when the claim is `unknown`. */
  readonly unknown?: string;
}

/** Supported claims over all claims, with the percentage rounded to the nearest whole number. */
export interface CitationQualityScore {
  readonly supported: number;
  readonly claims: number;
  readonly percent: number;
}

/** Public claims counted by status. */
export interface CitationQualityClaimCounts {
  readonly supported: number;
  readonly uncited: number;
  readonly unknown: number;
  readonly invalid: number;
}

/** One public answer with its per-claim score. */
export interface CitationQualityAnswer {
  readonly id: string;
  readonly question: string;
  /** Claims sorted by id. */
  readonly claims: readonly CitationQualityClaim[];
  readonly counts: CitationQualityClaimCounts;
  readonly score: CitationQualityScore;
}

/** The public counts the report publishes. */
export interface CitationQualityCounts extends CitationQualityClaimCounts {
  /** How many answers are public. */
  readonly answers: number;
  /** How many claims the public answers make. */
  readonly claims: number;
  /** Answers left out because their ids are not public. */
  readonly withheld: number;
}

/** The public report: deterministic JSON or one HTML page. */
export interface CitationQualityReport {
  /** `CITATION_QUALITY_VERSION`; this release writes only 1. */
  readonly version: 1;
  readonly format: "mizzen-citation-quality";
  /** The snapshot every block was compared against. */
  readonly snapshot: string;
  readonly counts: CitationQualityCounts;
  /** Supported claims over every public claim. */
  readonly score: CitationQualityScore;
  /** Public answers, sorted by id. */
  readonly answers: readonly CitationQualityAnswer[];
  /** How many answers were left out because their ids are not public. */
  readonly withheld: number;
}

/** One reason the lab refused an input, positioned when the input gives a place. */
export interface CitationQualityProblem {
  /** JSON Pointer to the offending value, such as `/answers/0/claims/1`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `citation-quality.duplicate-answer`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
  /** The exact input span the problem concerns, when one is valid. */
  readonly pos?: SourcePos;
}

/** The result of building: the report only when every input value passed. */
export interface CitationQualityResult {
  readonly report?: CitationQualityReport;
  readonly problems: readonly CitationQualityProblem[];
}
