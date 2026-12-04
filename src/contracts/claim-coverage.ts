/**
 * The versioned Claim Coverage Map (#1630, #1633): one public JSON document and HTML page that maps a documentation
 * claim to the evidence it cites and to the exact source span where it is written.
 *
 * The map adds no second evidence vocabulary. Each citation names an id the versioned evidence vocabulary reads, and a
 * claim is `covered` only when at least one citation resolves to a `verified` record for the same snapshot. A claim
 * with no citation, or with only broken citations, is `unknown`: it never raises coverage and is never rendered as
 * proved. Only claim ids the input marks public appear; a withheld claim leaves a count behind, never its statement or
 * span.
 *
 * `createClaimCoverage`, `claimCoverageJson`, and `claimCoverageHtml` live in `../evidence/coverage.ts`; the contract
 * types here are type-only and add no runtime export.
 */
import type { EvidenceEntryInput, EvidenceState } from "./evidence.ts";
import type { SourcePos } from "./source.ts";

/** The Claim Coverage Map format this release writes. Only 1 exists. */
export type ClaimCoverageVersion = 1;

/** What a public claim's citations let a reader conclude. */
export type ClaimCoverageStatus = "covered" | "unknown";

/** One claim as the caller writes it, with the exact source span it occupies. */
export interface ClaimCoverageClaimInput {
  /** Stable id, unique in one input, such as `install-offline`. */
  readonly id: string;
  /** The sentence the documentation claims, published only when the id is public. */
  readonly statement: string;
  /** The exact place the claim is written, relative to the repository root. */
  readonly span: SourcePos;
  /** Evidence ids the claim cites; absent or empty means the claim is uncited. */
  readonly citations?: readonly string[];
}

/**
 * Everything a caller hands to the map: the snapshot and fixed day the evidence is read against, the claim ids a
 * public artifact may name, the claims, and the evidence entries they cite.
 */
export interface ClaimCoverageInput {
  /** `CLAIM_COVERAGE_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** The snapshot id the claims and evidence are read against, non-empty. */
  readonly snapshot: string;
  /** The fixed `YYYY-MM-DD` day the evidence is read on; the clock is never read. */
  readonly asOf: string;
  /** Whole days an evidence entry stays fresh; zero or more. */
  readonly maxAgeDays: number;
  /** The claim ids a public artifact may name; every other claim is withheld. */
  readonly public: readonly string[];
  /** Every claim the map knows, public or withheld. */
  readonly claims: readonly ClaimCoverageClaimInput[];
  /** Every evidence entry the claims may cite. */
  readonly evidence: readonly EvidenceEntryInput[];
}

/** One citation as the public map shows it. */
export interface ClaimCoverageCitation {
  /** The evidence id the claim cites. */
  readonly id: string;
  /** The versioned evidence state: `verified`, `stale`, `missing`, `unknown`, or `invalid`. */
  readonly state: EvidenceState;
  /** True only for a `verified` record; the one state that raises coverage. */
  readonly resolved: boolean;
  /** The evidence vocabulary's sentence explaining the state. */
  readonly reason: string;
  /** The credential-free `https:` origin the evidence names; absent when it is not public. */
  readonly source?: string;
  /** The snapshot id the evidence was produced for; absent when the record has no evidence. */
  readonly snapshot?: string;
}

/** One public claim in the map, with its citations and derived status. */
export interface ClaimCoverageClaim {
  readonly id: string;
  readonly statement: string;
  /** The exact source span, unchanged from the input. */
  readonly span: SourcePos;
  /** `covered` exactly when at least one citation resolved. */
  readonly status: ClaimCoverageStatus;
  /** Every cited evidence id, sorted, with its state; empty for an uncited claim. */
  readonly citations: readonly ClaimCoverageCitation[];
}

/** The public counts the map publishes. */
export interface ClaimCoverageCounts {
  /** How many claims are public. */
  readonly claims: number;
  /** Public claims with at least one verified citation. */
  readonly covered: number;
  /** Public claims that are not covered. */
  readonly unknown: number;
  /** Public claims that cite no evidence at all. */
  readonly uncited: number;
  /** Public claims that cite evidence but none of it is verified. */
  readonly broken: number;
  /** Covered share of public claims, 0 to 100 with two decimals; `null` when no claim is public. */
  readonly percent: number | null;
}

/** The public map: deterministic JSON or one HTML page. */
export interface ClaimCoverageReport {
  /** `CLAIM_COVERAGE_VERSION`; this release writes only 1. */
  readonly version: 1;
  readonly format: "mizzen-claim-coverage-map";
  /** The snapshot the claims and evidence were read against. */
  readonly snapshot: string;
  readonly counts: ClaimCoverageCounts;
  /** Public claims, sorted by id. */
  readonly claims: readonly ClaimCoverageClaim[];
  /** How many claims were left out because their ids are not public. */
  readonly withheld: number;
}

/** One reason the map refused an input, positioned when the input gives a place. */
export interface ClaimCoverageProblem {
  /** JSON Pointer to the offending value, such as `/claims/0/span`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `claim-coverage.duplicate-claim`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
  /** The exact input span the problem concerns, when one is valid. */
  readonly pos?: SourcePos;
}

/** The result of building: the report only when every input value passed. */
export interface ClaimCoverageResult {
  readonly report?: ClaimCoverageReport;
  readonly problems: readonly ClaimCoverageProblem[];
}
