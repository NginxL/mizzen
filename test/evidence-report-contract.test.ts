/**
 * The SARIF, JUnit, and coverage evidence contract, checked against the fixtures the implementation and the installed
 * case read. Every expected report names its format, id, source, and snapshot; every record keeps that binding; and a
 * fault or failed result keeps the whole report `invalid`.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { EVIDENCE_REPORT_INTEROP_VERSION } from "../src/contracts/version.ts";
import type { EvidenceReport, EvidenceReportInput } from "../src/contracts/evidence-report.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/evidence-report-interop", import.meta.url));

interface Case {
  readonly name: string;
  readonly input: EvidenceReportInput;
  readonly expected: EvidenceReport;
}

/** Every fixture pair, sorted by name so the checks keep one order. */
const CASES: readonly Case[] = readdirSync(FIXTURE)
  .filter((name) => name.endsWith("-input.json"))
  .map((name) => name.slice(0, -"-input.json".length))
  .sort()
  .map((name) => ({
    name,
    input: JSON.parse(readFileSync(join(FIXTURE, `${name}-input.json`), "utf8")) as EvidenceReportInput,
    expected: JSON.parse(readFileSync(join(FIXTURE, `${name}-expected.json`), "utf8")) as EvidenceReport,
  }));

/** The cases that could be read; the others exercise a report fault. */
const SUCCESS = CASES.filter((entry) => entry.expected.problems.length === 0 && entry.expected.records.length > 0);

test("every expected report carries version 1, its format, id, and snapshot binding", () => {
  assert.equal(EVIDENCE_REPORT_INTEROP_VERSION, 1);
  for (const { name, input, expected } of CASES) {
    assert.equal(expected.version, 1, `${name} version`);
    assert.equal(expected.format, input.format, `${name} format`);
    assert.equal(expected.id, input.id, `${name} id`);
    assert.deepEqual(
      expected.snapshot,
      { id: input.snapshot, expected: input.expectedSnapshot, matches: input.snapshot === input.expectedSnapshot },
      `${name} snapshot binding`,
    );
  }
});

test("every record keeps the report source and snapshot, with one sorted unique id", () => {
  for (const { name, input, expected } of CASES) {
    const ids = expected.records.map((record) => record.id);
    assert.deepEqual(ids, [...ids].sort(), `${name} records are sorted by id`);
    assert.equal(new Set(ids).size, ids.length, `${name} record ids are unique`);
    for (const record of expected.records) {
      assert.ok(record.id.startsWith(`${input.id}#`), `${name} record ${record.id} derives from the report id`);
      assert.deepEqual(record.source, input.source, `${name} record ${record.id} keeps the source`);
      assert.deepEqual(record.snapshot, expected.snapshot, `${name} record ${record.id} keeps the snapshot`);
      assert.notEqual(record.reason.message.trim(), "", `${name} record ${record.id} explains its state`);
    }
  }
});

test("the fixtures cover verified, invalid, unknown, and missing evidence", () => {
  const states = new Set<string>();
  for (const { expected } of CASES) {
    states.add(expected.status);
    for (const record of expected.records) states.add(record.status);
  }
  for (const state of ["verified", "invalid", "unknown", "missing"]) assert.ok(states.has(state), `${state} is covered`);
});

test("a fault keeps its report invalid and carries a code, a message, and a position when one exists", () => {
  for (const { name, expected } of CASES) {
    if (expected.problems.length === 0) continue;
    assert.equal(expected.status, "invalid", `${name} is invalid`);
    assert.equal(expected.records.length, 0, `${name} fabricates no record`);
    assert.equal(expected.reason.code, expected.problems[0]!.code, `${name} reason names the fault`);
    for (const problem of expected.problems) {
      assert.equal(problem.severity, "error", `${name} fault severity`);
      assert.notEqual(problem.message.trim(), "", `${name} fault message`);
      if (problem.pos === undefined) continue;
      assert.notEqual(problem.pos.file.trim(), "", `${name} fault file`);
      assert.ok(problem.pos.line >= 1 && problem.pos.column >= 1, `${name} fault points inside the report`);
      assert.ok(problem.pos.endLine >= problem.pos.line, `${name} fault span ends after it starts`);
    }
  }
});

test("a readable report summarizes its records conservatively", () => {
  for (const { name, expected } of SUCCESS) {
    const status = expected.records.every((record) => record.status === "verified")
      ? "verified"
      : expected.records.some((record) => record.status === "invalid")
        ? "invalid"
        : "unknown";
    assert.equal(expected.status, status, `${name} summary`);
  }
});

test("coverage carries a percentage and test outcomes stay explicit", () => {
  const coverage = CASES.find((entry) => entry.name === "coverage")!.expected;
  const covered = coverage.records.find((record) => record.location?.path === "src/a.ts")!;
  assert.deepEqual(covered.observation, { metric: "coverage.lines", unit: "percent", value: 50 });
  const empty = coverage.records.find((record) => record.location?.path === "src/empty.ts")!;
  assert.equal(empty.status, "unknown");
  assert.equal(empty.observation, undefined, "a file with no countable line has no value");

  const junit = CASES.find((entry) => entry.name === "junit")!.expected;
  assert.deepEqual(
    junit.records.map((record) => record.observation?.outcome),
    ["failed", "passed", "skipped"],
  );
  assert.deepEqual(
    junit.records.map((record) => record.status),
    ["invalid", "verified", "unknown"],
  );
});
