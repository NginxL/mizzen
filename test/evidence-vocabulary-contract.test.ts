/**
 * The Versioned Evidence Vocabulary contract, checked against the fixtures the implementation and the installed case
 * read. The fixtures must cover every state, every record must carry a reason, and an absent signal must stay absent
 * instead of becoming zero or verified.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { EVIDENCE_VOCABULARY_VERSION } from "../src/contracts/version.ts";
import type {
  EvidenceEntryInput,
  EvidenceProblem,
  EvidenceRecord,
  EvidenceState,
  EvidenceVocabularyInput,
  EvidenceVocabularyReport,
} from "../src/contracts/evidence.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/evidence-vocabulary", import.meta.url));
const STATES: readonly EvidenceState[] = ["verified", "stale", "missing", "unknown", "invalid"];

/** Reads one fixture file as the public input. */
function input(name: string): EvidenceVocabularyInput {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as EvidenceVocabularyInput;
}

/** Reads one expected report. */
function expected(name: string): EvidenceVocabularyReport {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as EvidenceVocabularyReport;
}

/** The record with one id, which every fixture report must carry once. */
function record(report: EvidenceVocabularyReport, id: string): EvidenceRecord {
  const found = report.records.filter((entry: EvidenceRecord) => entry.id === id);
  assert.equal(found.length, 1, `the report carries one record for ${id}`);
  return found[0]!;
}

/** Compares two positions for the fixture's ordering rules. */
function comparePos(a: EvidenceProblem["pos"], b: EvidenceProblem["pos"]): number {
  if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? -1 : 1;
  return a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column || a.endLine - b.endLine || a.endColumn - b.endColumn;
}

test("the fixture input is well formed and names every id once", () => {
  const fixture = input("input.json");
  assert.equal(fixture.snapshot, "snap-2026-05-01");
  assert.match(fixture.asOf, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Number.isInteger(fixture.maxAgeDays) && fixture.maxAgeDays >= 0);
  const ids = (fixture.entries ?? []).map((entry: EvidenceEntryInput) => entry.id);
  assert.equal(new Set(ids).size, ids.length, "entry ids are unique");
  assert.ok(ids.every((id: string) => id.trim() !== ""), "entry ids are non-empty");
});

test("the expected report is versioned, sorted, and covers all five states", () => {
  const report = expected("expected.json");
  assert.equal(report.format, EVIDENCE_VOCABULARY_VERSION);
  assert.equal(EVIDENCE_VOCABULARY_VERSION, 1);
  assert.deepEqual(report.records.map((entry: EvidenceRecord) => entry.id), [...report.records.map((entry: EvidenceRecord) => entry.id)].sort());
  assert.deepEqual([...new Set(report.records.map((entry: EvidenceRecord) => entry.status))].sort(), [...STATES].sort());
});

test("every record carries a reason, and only a present entry carries a source and snapshot", () => {
  const report = expected("expected.json");
  for (const entry of report.records) {
    assert.notEqual(entry.reason.code.trim(), "", `${entry.id} names a reason code`);
    assert.notEqual(entry.reason.message.trim(), "", `${entry.id} explains its reason`);
    const absent = entry.id === "test-required-absent";
    assert.equal(entry.source === undefined, absent, `${entry.id} source presence`);
    assert.equal(entry.snapshot === undefined, absent, `${entry.id} snapshot presence`);
    if (entry.snapshot !== undefined) assert.equal(entry.snapshot.matches, entry.snapshot.id === entry.snapshot.expected);
  }
});

test("an absent signal is never zero or verified, while a recorded zero is a real value", () => {
  const report = expected("expected.json");
  const noValue = record(report, "bench-no-value");
  assert.equal(noValue.status, "unknown");
  assert.equal(noValue.reason.code, "evidence.no-value");
  assert.equal(noValue.observation?.value, undefined, "the absent value stays absent");
  assert.ok(!Object.hasOwn(noValue.observation ?? {}, "value"), "no value key is written");

  for (const id of ["test-no-observation", "test-required-absent"]) {
    assert.equal(record(report, id).status, "missing");
    assert.notEqual(record(report, id).status, "verified");
  }

  const zero = record(report, "bench-zero");
  assert.equal(zero.status, "verified");
  assert.equal(zero.observation?.value, 0, "zero is a recorded value, not an absence");
});

test("the duplicate fixture reports an invalid record and a positioned problem", () => {
  const report = expected("expected-duplicate.json");
  assert.equal(report.format, EVIDENCE_VOCABULARY_VERSION);
  assert.equal(record(report, "test-dup").status, "invalid");
  assert.equal(record(report, "test-dup").reason.code, "evidence.duplicate-id");
  assert.equal(report.problems.length, 1);
  const [problem] = report.problems;
  assert.equal(problem?.code, "evidence.duplicate-id");
  assert.equal(problem?.severity, "error");
  assert.deepEqual(problem?.pos, { file: "evidence.lock.json", line: 20, column: 5, endLine: 20, endColumn: 40 });
  assert.deepEqual(report.problems, [...report.problems].sort((a, b) => comparePos(a.pos, b.pos) || a.code.localeCompare(b.code)));
});
