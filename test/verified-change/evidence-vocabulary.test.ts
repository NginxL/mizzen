/**
 * `acc-030-evidence-vocabulary` on the compiled package: `tsc` builds the package into a temporary folder and the case
 * imports `evidence/vocabulary.js` as a consumer of the artifact does, without the engine or the test sources. It then
 * reads the checked-in fixture, asserts every state keeps its reason, source, and snapshot, and checks that an absent
 * signal never becomes zero or verified.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { EvidenceRecord, EvidenceVocabularyInput, EvidenceVocabularyReport } from "../../src/contracts/evidence.ts";
import type * as VocabularyModule from "../../src/evidence/vocabulary.ts";

const PACKAGE = fileURLToPath(new URL("../../", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/evidence-vocabulary", import.meta.url));

let compiled: string;
let module: typeof VocabularyModule;
let version: number;

/** Reads one fixture file as the public input. */
function input(name: string): EvidenceVocabularyInput {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as EvidenceVocabularyInput;
}

/** Reads one expected report. */
function expected(name: string): EvidenceVocabularyReport {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as EvidenceVocabularyReport;
}

/** The compiled reader's report for one fixture, checked against the format version it published. */
function reportOf(name: string): EvidenceVocabularyReport {
  const report = module.readEvidenceVocabulary(input(name));
  assert.equal(report.format, version);
  return report;
}

/** The record with one id. */
function record(report: EvidenceVocabularyReport, id: string): EvidenceRecord {
  const found = report.records.filter((entry) => entry.id === id);
  assert.equal(found.length, 1, `the report carries one record for ${id}`);
  return found[0]!;
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "evidence-vocabulary-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", compiled],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  module = (await import(pathToFileURL(join(compiled, "evidence", "vocabulary.js")).href)) as typeof VocabularyModule;
  const contracts = (await import(pathToFileURL(join(compiled, "contracts", "index.js")).href)) as Record<string, unknown>;
  version = contracts.EVIDENCE_VOCABULARY_VERSION as number;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("the compiled package reads every state with its reason, source, and snapshot", () => {
  assert.equal(version, 1);
  assert.deepEqual(reportOf("input.json"), expected("expected.json"));
});

test("the compiled package keeps an absent signal absent instead of zero or verified", () => {
  const report = reportOf("input.json");
  const noValue = record(report, "bench-no-value");
  assert.equal(noValue.status, "unknown");
  assert.ok(!Object.hasOwn(noValue.observation ?? {}, "value"), "an absent value keeps no key");
  assert.equal(record(report, "test-required-absent").status, "missing");
  assert.equal(record(report, "test-required-absent").source, undefined);
  assert.equal(record(report, "bench-zero").status, "verified");
  assert.equal(record(report, "bench-zero").observation?.value, 0);
});

test("the compiled package reports a duplicate id at its entry span", () => {
  assert.deepEqual(reportOf("duplicate.json"), expected("expected-duplicate.json"));
});
