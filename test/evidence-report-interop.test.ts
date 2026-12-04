/**
 * Read a SARIF 2.1.0, JUnit, and LCOV report offline and compare the normalized evidence with the checked-in
 * expectations. Reordering a report's results never changes the normalized records, and a broken report, another
 * snapshot, or an unresolved source stays `invalid`.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { EvidenceReport, EvidenceReportInput } from "../src/contracts/evidence-report.ts";
import { readEvidenceReport } from "../src/evidence/interop.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/evidence-report-interop", import.meta.url));

/** Reads one fixture input. */
function input(name: string): EvidenceReportInput {
  return JSON.parse(readFileSync(join(FIXTURE, `${name}-input.json`), "utf8")) as EvidenceReportInput;
}

/** Reads one expected report. */
function expected(name: string): EvidenceReport {
  return JSON.parse(readFileSync(join(FIXTURE, `${name}-expected.json`), "utf8")) as EvidenceReport;
}

/** A valid input that one test overrides to reach a branch. */
const BASE: EvidenceReportInput = {
  id: "report",
  format: "coverage",
  text: "SF:src/a.ts\nDA:1,1\nend_of_record",
  source: { kind: "benchmark", origin: "https://ci.example.org/runs/1" },
  snapshot: "snap-1",
  expectedSnapshot: "snap-1",
  path: "reports/report",
};

/** The first problem code of a read, which a malformed input always has. */
function problemCode(text: string, format: EvidenceReportInput["format"] = "coverage"): string | undefined {
  return readEvidenceReport({ ...BASE, format, text }).problems[0]?.code;
}

test("every checked-in fixture normalizes to its expected report", () => {
  const names = readdirSync(FIXTURE)
    .filter((name) => name.endsWith("-input.json"))
    .map((name) => name.slice(0, -"-input.json".length))
    .sort();
  for (const name of names) {
    assert.deepEqual(readEvidenceReport(input(name)), expected(name), name);
  }
});

test("reordering a report's results gives the same records", () => {
  const sarif = input("sarif");
  const log = JSON.parse(sarif.text) as { runs: { results?: unknown[] }[] };
  log.runs[0]!.results = [...(log.runs[0]!.results ?? [])].reverse();
  assert.deepEqual(
    readEvidenceReport({ ...sarif, text: JSON.stringify(log) }).records,
    expected("sarif").records,
  );

  const reorderedJunit = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="unit">
    <testcase classname="a.B" name="skips"><skipped/></testcase>
    <testcase classname="a.B" name="fails"><failure message="boom"/></testcase>
    <testcase classname="a.B" name="passes" file="src/a.ts" line="4"/>
  </testsuite>
</testsuites>
`;
  assert.deepEqual(readEvidenceReport({ ...input("junit"), text: reorderedJunit }).records, expected("junit").records);

  const reorderedCoverage = "SF:src/empty.ts\nLF:0\nLH:0\nend_of_record\nSF:src/a.ts\nDA:1,2\nDA:2,0\nLF:2\nLH:1\nend_of_record\n";
  assert.deepEqual(readEvidenceReport({ ...input("coverage"), text: reorderedCoverage }).records, expected("coverage").records);
});

test("an empty id, snapshot, or expected snapshot is an input error, not evidence", () => {
  assert.throws(() => readEvidenceReport({ ...BASE, id: " " }));
  assert.throws(() => readEvidenceReport({ ...BASE, snapshot: "" }));
  assert.throws(() => readEvidenceReport({ ...BASE, expectedSnapshot: " " }));
});

test("an unresolved source or another snapshot is invalid without reading the report", () => {
  const unresolved = readEvidenceReport({ ...BASE, source: { kind: "benchmark", origin: "https://user:pass@ci.example.org/run" } });
  assert.equal(unresolved.status, "invalid");
  assert.equal(unresolved.reason.code, "evidence-report.unresolved-source");
  const mismatch = readEvidenceReport({ ...BASE, snapshot: "snap-0" });
  assert.equal(mismatch.status, "invalid");
  assert.equal(mismatch.reason.code, "evidence-report.snapshot-mismatch");
});

test("SARIF structure and levels are read or refused", () => {
  assert.equal(problemCode("[]", "sarif"), "evidence-report.unreadable");
  assert.equal(problemCode('{"version":"2.1.0"}', "sarif"), "evidence-report.unreadable");
  assert.equal(problemCode('{"version":"2.1.0","runs":[5]}', "sarif"), "evidence-report.unreadable");
  assert.equal(problemCode('{"version":"2.1.0","runs":[{"results":5}]}', "sarif"), "evidence-report.unreadable");
  assert.equal(problemCode('{"version":"2.1.0","runs":[{"results":[5]}]}', "sarif"), "evidence-report.unreadable");
  assert.equal(problemCode('{"version":"2.1.0","runs":[{"results":[{"level":"fatal"}]}]}', "sarif"), "evidence-report.unreadable");

  const bare = readEvidenceReport({ ...BASE, format: "sarif", text: '{"version":"2.1.0","runs":[{"results":[{"level":"note"}]}]}' });
  assert.equal(bare.records[0]!.id, "report#sarif@run0:result@:0:0");
  assert.equal(bare.records[0]!.status, "unknown");
  assert.equal(bare.records[0]!.location, undefined);

  const pathOnly = readEvidenceReport({
    ...BASE,
    format: "sarif",
    text: '{"version":"2.1.0","runs":[{"results":[{"level":"none","locations":[{"physicalLocation":{"artifactLocation":{"uri":"src/a.ts"}}}]}]}]}',
  });
  assert.deepEqual(pathOnly.records[0]!.location, { path: "src/a.ts" });

  const duplicate = readEvidenceReport({
    ...BASE,
    format: "sarif",
    text: '{"version":"2.1.0","runs":[{"results":[{"ruleId":"r","level":"error"},{"ruleId":"r","level":"warning"}]}]}',
  });
  assert.deepEqual(duplicate.records.map((record) => record.id), ["report#sarif@run0:r@:0:0", "report#sarif@run0:r@:0:0~2"]);
});

test("JUnit structure and cases are read or refused", () => {
  assert.equal(problemCode("<!DOCTYPE testsuite><testsuite/>", "junit"), "evidence-report.unreadable");
  assert.equal(problemCode("<html/>", "junit"), "evidence-report.unreadable");
  assert.equal(problemCode("<testsuites><testcase name=\"a\"/></testsuites>", "junit"), "evidence-report.unreadable");
  assert.equal(problemCode("<testsuite><testcase/></testsuite>", "junit"), "evidence-report.unreadable");
  assert.equal(problemCode("not xml", "junit"), "evidence-report.unreadable");

  const nested = readEvidenceReport({
    ...BASE,
    format: "junit",
    text: '<testsuite name="outer"><testsuite name="inner"><testcase name="a" file="src/a.ts"/></testsuite></testsuite>',
  });
  assert.equal(nested.status, "verified");
  assert.equal(nested.records[0]!.id, "report#a");
  assert.deepEqual(nested.records[0]!.location, { path: "src/a.ts" });
});

test("malformed LCOV is refused at the line that broke it", () => {
  assert.equal(problemCode(""), undefined, "an empty coverage report is not malformed");
  assert.equal(problemCode("DA:1,1\nend_of_record"), "evidence-report.unreadable");
  assert.equal(problemCode("SF:src/a.ts\nSF:src/b.ts\nend_of_record"), "evidence-report.unreadable");
  assert.equal(problemCode("SF:\nend_of_record"), "evidence-report.unreadable");
  assert.equal(problemCode("SF:src/a.ts\nLF:x\nend_of_record"), "evidence-report.unreadable");
  assert.equal(problemCode("SF:src/a.ts\nLH:-1\nend_of_record"), "evidence-report.unreadable");
  assert.equal(problemCode("SF:src/a.ts\nLF:1\nLH:2\nend_of_record"), "evidence-report.unreadable");
  assert.equal(problemCode("end_of_record"), "evidence-report.unreadable");
  assert.equal(problemCode("SF:src/a.ts\nDA:0,1\nend_of_record"), "evidence-report.unreadable");
  assert.equal(problemCode("SF:src/a.ts\nDA:1,-1\nend_of_record"), "evidence-report.unreadable");
  assert.equal(problemCode("SF:src/a.ts\nDA:1,1,x,y\nend_of_record"), "evidence-report.unreadable");
  assert.equal(problemCode("SF:src/a.ts\nDA:1,1"), "evidence-report.unreadable");
  const positioned = readEvidenceReport({ ...BASE, text: "SF:src/a.ts\nDA:oops\nend_of_record" });
  assert.deepEqual(positioned.problems[0]!.pos, { file: "reports/report", line: 2, column: 1, endLine: 2, endColumn: 7 });
});

test("LCOV accepts a checksum, other fields, CRLF, and derives a summary from DA lines", () => {
  const derived = readEvidenceReport({
    ...BASE,
    text: "TN:\nSF:src/a.ts\r\nBRDA:1,0,0,1\nDA:1,1,checksum\nDA:2,0\nend_of_record\r\nSF:src/b.ts\nLF:0\nLH:0\nend_of_record\n",
  });
  assert.equal(derived.status, "unknown");
  assert.deepEqual(derived.records[0]!.observation, { metric: "coverage.lines", unit: "percent", value: 50 });
  assert.equal(derived.records[1]!.status, "unknown");
});
