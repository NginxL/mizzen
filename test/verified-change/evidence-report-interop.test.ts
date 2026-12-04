/**
 * `acc-030-evidence-report-interop` on the compiled package: `tsc` builds the package into a temporary folder, the
 * checked-in fixtures are copied to a clean project outside the repository, and the case imports
 * `evidence/interop.js` from the artifact as a consumer does. SARIF, JUnit, and LCOV normalize to the expected
 * evidence; a broken report, an unsupported version, an unresolved source, or another snapshot stays unverified.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";
import type * as InteropModule from "../../src/evidence/interop.ts";
import type { EvidenceReport, EvidenceReportInput } from "../../src/contracts/evidence-report.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/evidence-report-interop", import.meta.url));

let compiled: string;
let project: string;
let interop: typeof InteropModule;
let contracts: typeof Contracts;

/** Every fixture name, sorted, so the case reports in one order. */
const NAMES = readdirSync(FIXTURE)
  .filter((name) => name.endsWith("-input.json"))
  .map((name) => name.slice(0, -"-input.json".length))
  .sort();

/** Reads one copied input from the clean project. */
function input(name: string): EvidenceReportInput {
  return JSON.parse(readFileSync(join(project, `${name}-input.json`), "utf8")) as EvidenceReportInput;
}

/** Reads one copied expected report from the clean project. */
function expected(name: string): EvidenceReport {
  return JSON.parse(readFileSync(join(project, `${name}-expected.json`), "utf8")) as EvidenceReport;
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "evidence-report-package-"));
  project = mkdtempSync(join(tmpdir(), "evidence-report-project-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", compiled],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  cpSync(FIXTURE, project, { recursive: true });
  interop = (await import(pathToFileURL(join(compiled, "evidence", "interop.js")).href)) as typeof InteropModule;
  contracts = (await import(pathToFileURL(join(compiled, "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => {
  rmSync(compiled, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("#1625 the installed package normalizes SARIF, JUnit, and coverage offline", () => {
  assert.equal(contracts.EVIDENCE_REPORT_INTEROP_VERSION, 1);
  for (const name of NAMES) {
    const report = interop.readEvidenceReport(input(name));
    assert.equal(report.version, 1);
    assert.deepEqual(report, expected(name), name);
  }
});

test("a broken report or an unresolved source cannot become verified", () => {
  for (const name of NAMES) {
    const report = interop.readEvidenceReport(input(name));
    if (report.problems.length === 0) continue;
    assert.equal(report.status, "invalid", name);
    assert.equal(report.records.length, 0, name);
    assert.notEqual(report.reason.code.trim(), "", name);
  }
  const malformed = interop.readEvidenceReport(input("malformed-junit"));
  assert.deepEqual(malformed.problems[0]!.pos, { file: "reports/junit.xml", line: 1, column: 31, endLine: 1, endColumn: 31 });
});
