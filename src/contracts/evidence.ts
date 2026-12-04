/**
 * The versioned vocabulary one evidence record is read with. A record's state is one of `verified`, `stale`,
 * `missing`, `unknown`, or `invalid`, and every state keeps the reason, the source, and the snapshot binding that
 * produced it. An absent signal stays absent: a missing observation or value is never read as zero, and an
 * unknown age or snapshot is never read as verified.
 */
import type { SourcePos } from "./source.ts";

/** The evidence vocabulary format this build writes and reads. Additive fields keep it; a meaning change bumps it. */
export type EvidenceVocabularyFormat = 1;

/** What a reader may conclude from one evidence record. */
export type EvidenceState = "verified" | "stale" | "missing" | "unknown" | "invalid";

/** The kind of result the evidence records, matching the envelope the engine already ingests. */
export type EvidenceKind = "test" | "ci" | "benchmark";

/** The outcome a test or CI run records. A benchmark may record a value instead. */
export type EvidenceOutcome = "passed" | "failed" | "skipped";

/**
 * The stable reason one record has its state. `evidence.verified` and `evidence.expired` are the only reasons that
 * settle a claim; every other reason leaves it unsettled or rejects it.
 */
export type EvidenceReasonCode =
  | "evidence.verified"
  | "evidence.expired"
  | "evidence.absent"
  | "evidence.no-observation"
  | "evidence.no-value"
  | "evidence.no-execution-time"
  | "evidence.future"
  | "evidence.skipped"
  | "evidence.snapshot-mismatch"
  | "evidence.failed"
  | "evidence.duplicate-id"
  | "evidence.invalid-source"
  | "evidence.invalid-execution-time"
  | "evidence.invalid-observation";

/** Why one record has its state, in a stable code and a sentence a reader can act on. */
export interface EvidenceReason {
  readonly code: EvidenceReasonCode;
  readonly message: string;
}

/** Where the evidence came from: the producer kind and the HTTPS origin or run address it names. */
export interface EvidenceSource {
  readonly kind: EvidenceKind;
  /** The origin the producer recorded, such as `https://ci.example.org/runs/42`; never derived from the evidence. */
  readonly origin: string;
}

/** The snapshot the evidence was produced for, read against the snapshot being read. */
export interface EvidenceSnapshotBinding {
  /** The snapshot id the evidence names. */
  readonly id: string;
  /** The snapshot id the reader asked about. */
  readonly expected: string;
  /** True only when the two ids are equal. */
  readonly matches: boolean;
}

/**
 * The signal the evidence records. Every field is optional: an absent `value` is unknown, never zero, and an absent
 * `outcome` does not mean the run passed.
 */
export interface EvidenceObservation {
  readonly outcome?: EvidenceOutcome;
  readonly metric?: string;
  readonly unit?: string;
  readonly value?: number;
}

/** One evidence record in the report, with the reason, source, and snapshot binding that produced its state. */
export interface EvidenceRecord {
  readonly id: string;
  readonly status: EvidenceState;
  readonly reason: EvidenceReason;
  /** Absent when no evidence exists for the id; never fabricated for a missing record. */
  readonly source?: EvidenceSource;
  /** Absent when no evidence exists for the id; a record with evidence always carries its binding. */
  readonly snapshot?: EvidenceSnapshotBinding;
  /** The recorded UTC execution time, when it is valid; absent stays absent. */
  readonly executedAt?: string;
  /** Whole days between the execution day and the as-of day; present only for `verified` and `stale`. */
  readonly ageDays?: number;
  /** The recorded signal, unchanged; absent stays absent. */
  readonly observation?: EvidenceObservation;
}

/** One input evidence entry, as a producer records it. */
export interface EvidenceEntryInput {
  /** Stable id, unique in one input; two entries with one id are a duplicate. */
  readonly id: string;
  readonly source: EvidenceSource;
  /** The snapshot id the evidence was produced for. */
  readonly snapshot: string;
  /** The actual execution time in UTC, `YYYY-MM-DDTHH:mm:ssZ` or with three fractional digits. */
  readonly executedAt?: string;
  readonly observation?: EvidenceObservation;
  /** Where the entry is written, used only to position a diagnostic. */
  readonly pos?: SourcePos;
}

/**
 * The reader's input: the snapshot being read, the as-of day, the freshness limit, the ids a claim cites, and the
 * entries that exist. `required` names evidence a consumer expects, so an absent entry becomes a `missing` record
 * instead of disappearing from the report.
 */
export interface EvidenceVocabularyInput {
  /** The snapshot id the reader is verifying against, non-empty. */
  readonly snapshot: string;
  /** The fixed `YYYY-MM-DD` day the read happens on; the clock is never read. */
  readonly asOf: string;
  /** Whole days an entry stays fresh; zero or more. */
  readonly maxAgeDays: number;
  /** Evidence ids a claim cites; an id with no entry is reported `missing`. */
  readonly required?: readonly string[];
  readonly entries?: readonly EvidenceEntryInput[];
}

/** One positioned problem with the input itself, such as one id recorded twice. */
export interface EvidenceProblem {
  readonly code: "evidence.duplicate-id" | "evidence.invalid-entry";
  readonly severity: "error";
  readonly message: string;
  readonly pos?: SourcePos;
}

/** The whole read: one record per id, sorted, plus the problems found while reading. */
export interface EvidenceVocabularyReport {
  readonly format: EvidenceVocabularyFormat;
  /** The snapshot id the report was read against. */
  readonly snapshot: string;
  /** One record per id, sorted by id; `missing` records are included. */
  readonly records: readonly EvidenceRecord[];
  /** Input problems, sorted by position; an empty list is not a success until every record is read. */
  readonly problems: readonly EvidenceProblem[];
}
