/**
 * The normalized evidence one SARIF 2.1.0, JUnit XML, or LCOV coverage report becomes. The reader records where the
 * report came from, which snapshot it was produced for, and one state per result, so a broken report or an
 * unresolved source can never become `verified`. Reading is pure and offline: it parses text, never runs the tool
 * that wrote it.
 */
import type {
  EvidenceObservation,
  EvidenceSnapshotBinding,
  EvidenceSource,
  EvidenceState,
} from "./evidence.ts";
import type { SourcePos } from "./source.ts";

/** The report format this build reads. */
export type EvidenceReportFormat = "sarif" | "junit" | "coverage";

/** The normalized evidence report format. Additive fields and codes keep it; a meaning change bumps it. */
export type EvidenceReportVersion = 1;

/** One report as the caller hands it to the reader, with its provenance and snapshot fixed explicitly. */
export interface EvidenceReportInput {
  /** Stable evidence id for the whole report; every result id derives from it. */
  readonly id: string;
  readonly format: EvidenceReportFormat;
  /** The report text exactly as the producer wrote it. It is parsed, never executed. */
  readonly text: string;
  /** Where the report came from: the producer kind and the HTTPS origin it names. Never derived from the text. */
  readonly source: EvidenceSource;
  /** The snapshot id recorded with the report. */
  readonly snapshot: string;
  /** The snapshot id the reader asks about; a mismatch cannot become `verified`. */
  readonly expectedSnapshot: string;
  /** The report's path, used only to position a diagnostic; defaults to `id`. */
  readonly path?: string;
}

/** Why one normalized record or the whole report has its state. */
export type EvidenceReportReasonCode =
  | "evidence-report.verified"
  | "evidence-report.failed"
  | "evidence-report.unsettled"
  | "evidence-report.skipped"
  | "evidence-report.no-value"
  | "evidence-report.empty"
  | "evidence-report.unreadable"
  | "evidence-report.unsupported-version"
  | "evidence-report.unresolved-source"
  | "evidence-report.snapshot-mismatch";

/** The stable code and sentence behind one state. */
export interface EvidenceReportReason {
  readonly code: EvidenceReportReasonCode;
  readonly message: string;
}

/** One normalized result, bound to the report's source and snapshot. */
export interface EvidenceReportRecord {
  /** `<report id>#<stable key>`, unique in one report and sorted by id. */
  readonly id: string;
  readonly status: EvidenceState;
  readonly reason: EvidenceReportReason;
  readonly source: EvidenceSource;
  readonly snapshot: EvidenceSnapshotBinding;
  /** Where the result points in the source tree, when the report names a location. */
  readonly location?: { readonly path: string; readonly line?: number; readonly column?: number };
  /** The recorded signal: an outcome for a test or finding, a metric for coverage. Absent stays absent. */
  readonly observation?: EvidenceObservation;
}

/** The fault that kept a report from being read, positioned in the report text when the format gives a position. */
export interface EvidenceReportProblem {
  readonly code: Extract<
    EvidenceReportReasonCode,
    "evidence-report.unreadable" | "evidence-report.unsupported-version" | "evidence-report.unresolved-source" | "evidence-report.snapshot-mismatch"
  >;
  readonly severity: "error";
  readonly message: string;
  readonly pos?: SourcePos;
}

/** The whole read: a conservative status, one reason, the normalized records, and every report fault. */
export interface EvidenceReport {
  readonly version: EvidenceReportVersion;
  readonly format: EvidenceReportFormat;
  /** The report id the caller supplied. */
  readonly id: string;
  readonly snapshot: EvidenceSnapshotBinding;
  /** `verified` only when every record is verified and no problem exists. */
  readonly status: EvidenceState;
  readonly reason: EvidenceReportReason;
  /** One record per result, sorted by id; empty when the report could not be read. */
  readonly records: readonly EvidenceReportRecord[];
  /** Report faults, sorted by position; a non-empty list always means `invalid`. */
  readonly problems: readonly EvidenceReportProblem[];
}
