/**
 * The Versioned Evidence Vocabulary implementation, exercised on the checked-in fixtures. Every record carries the
 * reason, source, and snapshot binding for its state; an absent observation or value stays absent instead of becoming
 * zero or `verified`, and a reversed input returns the same report.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { EvidenceRecord, EvidenceVocabularyInput, EvidenceVocabularyReport } from "../src/contracts/evidence.ts";
import { EVIDENCE_VOCABULARY_VERSION } from "../src/contracts/version.ts";
import { readEvidenceVocabulary } from "../src/evidence/vocabulary.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/evidence-vocabulary", import.meta.url));

/** Reads one fixture file as the reader's input. */
function input(name: string): EvidenceVocabularyInput {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as EvidenceVocabularyInput;
}

/** Reads one expected report. */
function expected(name: string): EvidenceVocabularyReport {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as EvidenceVocabularyReport;
}

/** The record with one id, which every report carries once. */
function record(report: EvidenceVocabularyReport, id: string): EvidenceRecord {
  const found = report.records.filter((entry) => entry.id === id);
  assert.equal(found.length, 1, `the report carries one record for ${id}`);
  return found[0]!;
}

test("every state reads from its reason, source, and snapshot binding", () => {
  assert.deepEqual(readEvidenceVocabulary(input("input.json")), expected("expected.json"));
  assert.equal(EVIDENCE_VOCABULARY_VERSION, 1);
});

test("the caller's array order never changes the report", () => {
  const fixture = input("input.json");
  const normal = readEvidenceVocabulary(fixture);
  const reversed = readEvidenceVocabulary({
    ...fixture,
    required: [...(fixture.required ?? [])].reverse(),
    entries: [...(fixture.entries ?? [])].reverse(),
  });
  assert.deepEqual(reversed, normal);
  assert.deepEqual(reversed.problems, []);
});

test("an absent signal never becomes zero or verified, while a recorded zero is a real value", () => {
  const report = readEvidenceVocabulary(input("input.json"));
  const noValue = record(report, "bench-no-value");
  assert.equal(noValue.status, "unknown");
  assert.equal(noValue.reason.code, "evidence.no-value");
  assert.ok(!Object.hasOwn(noValue.observation ?? {}, "value"), "no value key is written for an absent value");
  assert.equal(noValue.ageDays, undefined, "freshness is not decided without a value");

  for (const id of ["test-no-observation", "test-required-absent"]) {
    assert.equal(record(report, id).status, "missing");
    assert.equal(record(report, id).observation, undefined);
  }
  const absent = record(report, "test-required-absent");
  assert.equal(absent.source, undefined, "no source is fabricated for an absent entry");
  assert.equal(absent.snapshot, undefined, "no snapshot is fabricated for an absent entry");

  const zero = record(report, "bench-zero");
  assert.equal(zero.status, "verified");
  assert.equal(zero.observation?.value, 0);
});

test("a duplicate id is invalid and reports the later entry at its span", () => {
  assert.deepEqual(readEvidenceVocabulary(input("duplicate.json")), expected("expected-duplicate.json"));
  const fixture = input("duplicate.json");
  assert.deepEqual(readEvidenceVocabulary({ ...fixture, entries: [...(fixture.entries ?? [])].reverse() }), expected("expected-duplicate.json"));
});

test("invalid global input throws instead of becoming a record", () => {
  const fixture = input("input.json");
  assert.throws(() => readEvidenceVocabulary({ ...fixture, snapshot: " " }), /non-empty snapshot/);
  assert.throws(() => readEvidenceVocabulary({ ...fixture, asOf: "2026-02-30" }), /as-of day/);
  assert.throws(() => readEvidenceVocabulary({ ...fixture, maxAgeDays: -1 }), /non-negative whole maxAgeDays/);
});
