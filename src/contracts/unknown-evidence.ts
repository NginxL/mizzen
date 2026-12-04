/**
 * The versioned Unknown Evidence Map (#1634, #1639): one shareable JSON document and HTML page that maps every
 * unknown to the source span where it is written, the scope it belongs to, why it is unknown, and the evidence id that
 * would settle it.
 *
 * The map adds no second evidence vocabulary: each needed evidence id is read by the versioned evidence vocabulary,
 * and an entry becomes `resolved` only when that record is `verified` for the same snapshot. A stale, missing,
 * unknown, or invalid record keeps the entry open. Reconciliation names added, removed, resolved, reopened, and
 * changed entries and keeps the rest stable.
 *
 * `createUnknownEvidenceMap`, `unknownEvidenceJson`, `unknownEvidenceHtml`, and `reconcileUnknownEvidenceMaps` live
 * in `../evidence/unknown-map.ts`; the contract types here are type-only and add no runtime export.
 */
import type { EvidenceEntryInput, EvidenceState } from "./evidence.ts";
import type { KnowledgeScope } from "./knowledge.ts";
import type { SourcePos } from "./source.ts";

/** The Unknown Evidence Map format this release writes. Only 1 exists. */
export type UnknownEvidenceMapVersion = 1;

/** Whether an unknown still needs evidence, or a verified record settled it. */
export type UnknownEvidenceStatus = "open" | "resolved";

/** Why an unknown is unresolved, stated in the author's own terms. */
export type UnknownEvidenceReasonCode = "unknown" | "unsupported" | "documentation-gap" | "review-required";

/** The stable code and sentence that state why an entry is unknown. */
export interface UnknownEvidenceReason {
  readonly code: UnknownEvidenceReasonCode;
  readonly message: string;
}

/** One unknown as the caller writes it, with the source span, scope, reason, and evidence id that would settle it. */
export interface UnknownEvidenceEntryInput {
  /** Stable id, unique in one input, such as `install-offline`. */
  readonly id: string;
  /** The exact place the unknown is written, relative to the repository root. */
  readonly source: SourcePos;
  /** The dimensions the unknown is limited to; empty means it applies everywhere. */
  readonly scope: readonly KnowledgeScope[];
  /** Why the entry is unknown, in a stable code and a sentence a reader can act on. */
  readonly reason: UnknownEvidenceReason;
  /** The evidence id whose `verified` record closes the entry; no other state does. */
  readonly neededEvidence: string;
}

/**
 * Everything a caller hands to the map: the snapshot and fixed day the evidence is read against, the unknown ids a
 * public artifact may name, the unknowns, and the evidence entries they need.
 */
export interface UnknownEvidenceInput {
  /** `UNKNOWN_EVIDENCE_MAP_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** The snapshot id the unknowns and evidence are read against, non-empty. */
  readonly snapshot: string;
  /** The fixed `YYYY-MM-DD` day the evidence is read on; the clock is never read. */
  readonly asOf: string;
  /** Whole days an evidence entry stays fresh; zero or more. */
  readonly maxAgeDays: number;
  /** The unknown ids a public artifact may name; every other unknown is withheld. */
  readonly public: readonly string[];
  /** Every unknown the map knows, public or withheld. */
  readonly unknowns: readonly UnknownEvidenceEntryInput[];
  /** Every evidence entry an unknown may need. */
  readonly evidence: readonly EvidenceEntryInput[];
}

/** The evidence record a needed id resolved to, as the public map shows it. */
export interface UnknownEvidenceCitation {
  /** The needed evidence id. */
  readonly id: string;
  /** The versioned evidence state: `verified`, `stale`, `missing`, `unknown`, or `invalid`. */
  readonly state: EvidenceState;
  /** True only for a `verified` record; the one state that closes an unknown. */
  readonly resolved: boolean;
  /** The evidence vocabulary's sentence explaining the state. */
  readonly reason: string;
  /** The credential-free `https:` origin the evidence names; absent when it is not public. */
  readonly source?: string;
  /** The snapshot id the evidence was produced for; absent when the record has no evidence. */
  readonly snapshot?: string;
}

/** One public unknown in the map, with the evidence that settles it or keeps it open. */
export interface UnknownEvidenceEntry {
  readonly id: string;
  /** The exact source span, unchanged from the input. */
  readonly source: SourcePos;
  /** The scope limits, sorted by kind then value. */
  readonly scope: readonly KnowledgeScope[];
  readonly reason: UnknownEvidenceReason;
  /** The evidence id whose verified record closes the entry. */
  readonly neededEvidence: string;
  /** `resolved` exactly when the needed evidence record is `verified`. */
  readonly status: UnknownEvidenceStatus;
  /** The needed id's record; always present, even when no entry exists. */
  readonly evidence: UnknownEvidenceCitation;
}

/** The public counts the map publishes. */
export interface UnknownEvidenceCounts {
  /** How many unknowns are public. */
  readonly unknowns: number;
  /** Public unknowns whose needed evidence is not verified. */
  readonly open: number;
  /** Public unknowns closed by verified evidence. */
  readonly resolved: number;
  /** Unknowns left out because their ids are not public. */
  readonly withheld: number;
}

/** The public map: deterministic JSON or one HTML page. */
export interface UnknownEvidenceReport {
  /** `UNKNOWN_EVIDENCE_MAP_VERSION`; this release writes only 1. */
  readonly version: 1;
  readonly format: "mizzen-unknown-evidence-map";
  /** The snapshot the unknowns and evidence were read against. */
  readonly snapshot: string;
  readonly counts: UnknownEvidenceCounts;
  /** Public unknowns, sorted by id. */
  readonly unknowns: readonly UnknownEvidenceEntry[];
  /** How many unknowns were left out because their ids are not public. */
  readonly withheld: number;
}

/** One reason the map refused an input, positioned when the input gives a place. */
export interface UnknownEvidenceProblem {
  /** JSON Pointer to the offending value, such as `/unknowns/0/source`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `unknown-evidence.duplicate-unknown`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
  /** The exact input span the problem concerns, when one is valid. */
  readonly pos?: SourcePos;
}

/** The result of building: the report only when every input value passed. */
export interface UnknownEvidenceResult {
  readonly report?: UnknownEvidenceReport;
  readonly problems: readonly UnknownEvidenceProblem[];
}

/** How one stable entry changed between two reports. */
export type UnknownEvidenceChangeKind = "added" | "removed" | "resolved" | "reopened" | "changed";

/** One entry added, removed, resolved, reopened, or changed between two reports. */
export interface UnknownEvidenceChange {
  readonly id: string;
  readonly change: UnknownEvidenceChangeKind;
  /** The earlier status, absent for `added`. */
  readonly from?: UnknownEvidenceStatus;
  /** The later status, absent for `removed`. */
  readonly to?: UnknownEvidenceStatus;
}

/** The deterministic reconciliation of two public maps. */
export interface UnknownEvidenceComparison {
  /** `UNKNOWN_EVIDENCE_MAP_VERSION`; this release writes only 1. */
  readonly version: 1;
  /** The earlier snapshot id. */
  readonly baseline: string;
  /** The later snapshot id. */
  readonly current: string;
  /** Added, removed, resolved, reopened, and changed entries, sorted by id. */
  readonly changes: readonly UnknownEvidenceChange[];
  /** Entries unchanged in source, scope, reason, needed evidence, and status, sorted by id. */
  readonly stable: readonly UnknownEvidenceEntry[];
}
