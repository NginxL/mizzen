/**
 * Read evidence with the versioned vocabulary: one state, reason, source, and snapshot binding per id. The reader is
 * pure: it reads its input and no disk, clock, environment, or network, and two runs over the same input return the
 * same report. An absent signal stays absent, so a missing observation or value is never read as zero or verified.
 */
import { EVIDENCE_VOCABULARY_VERSION } from "../contracts/version.ts";
import { checkAsOf } from "../dates/as-of.ts";
import { canonicalJson } from "../data/canonical.ts";
import type {
  EvidenceEntryInput,
  EvidenceObservation,
  EvidenceProblem,
  EvidenceReasonCode,
  EvidenceRecord,
  EvidenceSnapshotBinding,
  EvidenceSource,
  EvidenceState,
  EvidenceVocabularyInput,
  EvidenceVocabularyReport,
} from "../contracts/evidence.ts";
import type { SourcePos } from "../contracts/source.ts";

const DAY = 86_400_000;

/** A UTC execution time: `YYYY-MM-DDTHH:mm:ssZ` or three fractional digits, as the evidence envelope writes it. */
const EXECUTED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

/** Compares strings by code point, never by locale. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compares two positions by file, then line, column, and end. A missing position sorts first. */
function comparePos(a: SourcePos | undefined, b: SourcePos | undefined): number {
  if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? -1 : 1;
  return byCode(a.file, b.file) || a.line - b.line || a.column - b.column || a.endLine - b.endLine || a.endColumn - b.endColumn;
}

/** Compares problems by position, then code, then message, so a reversed input sorts the same way. */
function compareProblems(a: EvidenceProblem, b: EvidenceProblem): number {
  return comparePos(a.pos, b.pos) || byCode(a.code, b.code) || byCode(a.message, b.message);
}

/** The parts of a record that come from the entry rather than its state. */
interface RecordParts {
  readonly source?: EvidenceSource;
  readonly snapshot?: EvidenceSnapshotBinding;
  readonly executedAt?: string;
  readonly ageDays?: number;
  readonly observation?: EvidenceObservation;
}

/** Builds one record, omitting every part that is absent rather than writing a placeholder. */
function recordOf(
  id: string,
  status: EvidenceState,
  code: EvidenceReasonCode,
  message: string,
  parts: RecordParts = {},
): EvidenceRecord {
  return {
    id,
    status,
    reason: { code, message },
    ...(parts.source === undefined ? {} : { source: parts.source }),
    ...(parts.snapshot === undefined ? {} : { snapshot: parts.snapshot }),
    ...(parts.executedAt === undefined ? {} : { executedAt: parts.executedAt }),
    ...(parts.ageDays === undefined ? {} : { ageDays: parts.ageDays }),
    ...(parts.observation === undefined ? {} : { observation: parts.observation }),
  };
}

/** A cited id with no entry: missing, with no fabricated source or snapshot. */
function absentRecord(id: string): EvidenceRecord {
  return recordOf(id, "missing", "evidence.absent", "No evidence is recorded for this id.");
}

/** The record one input entry produces, with the reason that decided its state. */
function entryRecord(entry: EvidenceEntryInput, input: EvidenceVocabularyInput): EvidenceRecord {
  const snapshot = { id: entry.snapshot, expected: input.snapshot, matches: entry.snapshot === input.snapshot };
  const source = entry.source;
  if (source.origin.trim() === "") {
    return recordOf(entry.id, "invalid", "evidence.invalid-source", "The evidence source needs a non-empty origin.", {
      source,
      snapshot,
    });
  }
  if (!snapshot.matches) {
    return recordOf(
      entry.id,
      "invalid",
      "evidence.snapshot-mismatch",
      `The evidence names snapshot "${entry.snapshot}", not "${input.snapshot}".`,
      { source, snapshot, ...(entry.executedAt === undefined ? {} : { executedAt: entry.executedAt }), ...(entry.observation === undefined ? {} : { observation: entry.observation }) },
    );
  }

  const executedAt = entry.executedAt;
  if (executedAt !== undefined && (!EXECUTED_AT.test(executedAt) || Number.isNaN(Date.parse(executedAt)))) {
    return recordOf(
      entry.id,
      "invalid",
      "evidence.invalid-execution-time",
      "The execution time must be UTC, such as 2026-05-01T09:00:00Z.",
      { source, snapshot, ...(entry.observation === undefined ? {} : { observation: entry.observation }) },
    );
  }
  const time = executedAt === undefined ? {} : { executedAt };
  const observation = entry.observation;
  if (observation === undefined || Object.keys(observation).length === 0) {
    return recordOf(entry.id, "missing", "evidence.no-observation", "The evidence records no observation; its value stays unknown.", {
      source,
      snapshot,
      ...time,
    });
  }
  if (observation.outcome === "failed") {
    return recordOf(entry.id, "invalid", "evidence.failed", "The evidence records a failed outcome.", {
      source,
      snapshot,
      ...time,
      observation,
    });
  }
  if (observation.value === undefined && observation.metric !== undefined) {
    return recordOf(entry.id, "unknown", "evidence.no-value", "The evidence records a metric but no value; the value is unknown, not zero.", {
      source,
      snapshot,
      ...time,
      observation,
    });
  }
  if (observation.value !== undefined && (observation.metric === undefined || observation.unit === undefined
    || observation.metric.trim() === "" || observation.unit.trim() === "")) {
    return recordOf(entry.id, "invalid", "evidence.invalid-observation", "An observation with a value also needs a metric and unit.", {
      source,
      snapshot,
      ...time,
      observation,
    });
  }
  if (observation.outcome === "skipped") {
    return recordOf(entry.id, "unknown", "evidence.skipped", "The evidence records a skipped outcome; skipped is not verified.", {
      source,
      snapshot,
      ...time,
      observation,
    });
  }
  if (executedAt === undefined) {
    return recordOf(entry.id, "unknown", "evidence.no-execution-time", "The evidence records no execution time, so its age is unknown.", {
      source,
      snapshot,
      observation,
    });
  }

  const age = (Date.parse(input.asOf) - Date.parse(executedAt.slice(0, 10))) / DAY;
  if (age < 0) {
    return recordOf(entry.id, "unknown", "evidence.future", "The evidence is dated after the as-of date, so it cannot settle the snapshot.", {
      source,
      snapshot,
      ...time,
      observation,
    });
  }
  if (age > input.maxAgeDays) {
    return recordOf(entry.id, "stale", "evidence.expired", `The evidence is ${age} days old; the limit is ${input.maxAgeDays} days.`, {
      source,
      snapshot,
      ...time,
      ageDays: age,
      observation,
    });
  }
  return recordOf(entry.id, "verified", "evidence.verified", "The evidence is fresh and settles the claim for the snapshot.", {
    source,
    snapshot,
    ...time,
    ageDays: age,
    observation,
  });
}

/**
 * Reads every entry and every cited id. Entries are sorted by id and canonical text before reading, so a duplicate
 * keeps the first canonical entry and the caller's array order never changes the report. Records are sorted by id and
 * problems by position; invalid global input throws rather than becoming a record.
 */
export function readEvidenceVocabulary(input: EvidenceVocabularyInput): EvidenceVocabularyReport {
  if (input.snapshot.trim() === "" || checkAsOf(input.asOf) !== undefined
    || !Number.isInteger(input.maxAgeDays) || input.maxAgeDays < 0) {
    throw new Error(
      "Evidence vocabulary needs a non-empty snapshot, an as-of day (YYYY-MM-DD), and a non-negative whole maxAgeDays.",
    );
  }

  const entries = [...(input.entries ?? [])].sort((a, b) => byCode(a.id, b.id) || byCode(canonicalJson(a), canonicalJson(b)));
  const first = new Map<string, EvidenceEntryInput>();
  const duplicates = new Set<string>();
  const problems: EvidenceProblem[] = [];
  for (const entry of entries) {
    if (entry.id.trim() === "") {
      problems.push({
        code: "evidence.invalid-entry",
        severity: "error",
        message: "An evidence entry needs a non-empty id.",
        ...(entry.pos === undefined ? {} : { pos: entry.pos }),
      });
      continue;
    }
    if (first.has(entry.id)) {
      duplicates.add(entry.id);
      problems.push({
        code: "evidence.duplicate-id",
        severity: "error",
        message: `Evidence id "${entry.id}" is recorded more than once; only the first canonical entry is read.`,
        ...(entry.pos === undefined ? {} : { pos: entry.pos }),
      });
      continue;
    }
    first.set(entry.id, entry);
  }

  const records = [...first.values()].map((entry) => duplicates.has(entry.id)
    ? recordOf(
      entry.id,
      "invalid",
      "evidence.duplicate-id",
      `Evidence id "${entry.id}" is recorded more than once; only the first canonical entry is read.`,
      {
        source: entry.source,
        snapshot: { id: entry.snapshot, expected: input.snapshot, matches: entry.snapshot === input.snapshot },
      },
    )
    : entryRecord(entry, input));
  for (const id of [...new Set(input.required ?? [])].sort(byCode)) {
    if (id.trim() === "") {
      problems.push({ code: "evidence.invalid-entry", severity: "error", message: "A required evidence id must be non-empty." });
    } else if (!first.has(id)) {
      records.push(absentRecord(id));
    }
  }
  records.sort((a, b) => byCode(a.id, b.id));
  problems.sort(compareProblems);
  return { format: EVIDENCE_VOCABULARY_VERSION, snapshot: input.snapshot, records, problems };
}
