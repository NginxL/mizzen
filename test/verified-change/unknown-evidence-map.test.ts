/**
 * `acc-030-unknown-evidence-map` on the compiled package: `tsc` builds the package into a temporary folder, the
 * checked-in fixture snapshots are copied to a clean project outside the repository, and the case imports
 * `evidence/unknown-map.js` from the artifact as a consumer does. Only verified evidence resolves an unknown; a failed
 * or missing record stays open, a private unknown is withheld, and the duplicate fixture gives its positioned
 * diagnostic.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";
import type * as UnknownMapModule from "../../src/evidence/unknown-map.ts";
import type { EvidenceState } from "../../src/contracts/evidence.ts";
import type {
  UnknownEvidenceComparison,
  UnknownEvidenceCounts,
  UnknownEvidenceInput,
  UnknownEvidenceStatus,
} from "../../src/contracts/unknown-evidence.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/unknown-evidence-map", import.meta.url));

interface ExpectedUnknown {
  readonly id: string;
  readonly status: UnknownEvidenceStatus;
  readonly neededEvidence: string;
  readonly evidenceState: EvidenceState;
}

interface ExpectedCase {
  readonly id: string;
  readonly input?: string;
  readonly report: boolean;
  readonly counts?: UnknownEvidenceCounts;
  readonly unknowns?: readonly ExpectedUnknown[];
  readonly withheld?: number;
  readonly codes: readonly string[];
  readonly paths: readonly string[];
  readonly pos?: { readonly file: string; readonly line: number; readonly column: number; readonly endLine: number; readonly endColumn: number };
}

const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly ExpectedCase[];
};

let compiled: string;
let project: string;
let unknowns: typeof UnknownMapModule;
let contracts: typeof Contracts;

/** Reads one copied input from the clean project. */
function input(name: string): UnknownEvidenceInput {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as UnknownEvidenceInput;
}

/** Reads one copied expected file from the clean project. */
function copied(name: string): string {
  return readFileSync(join(project, name), "utf8");
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "unknown-evidence-package-"));
  project = mkdtempSync(join(tmpdir(), "unknown-evidence-project-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  cpSync(FIXTURE, project, { recursive: true });
  unknowns = (await import(pathToFileURL(join(compiled, "dist", "evidence", "unknown-map.js")).href)) as typeof UnknownMapModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => {
  rmSync(compiled, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("#1641 the installed package exposes the unknown evidence map version", () => {
  assert.equal(contracts.UNKNOWN_EVIDENCE_MAP_VERSION, 1);
});

test("#1641 the installed package returns the checked-in reports and rejects the failure fixtures", () => {
  for (const entry of EXPECTED.cases) {
    if (entry.input === undefined || entry.id === "reconciliation") continue;
    const result = unknowns.createUnknownEvidenceMap(input(entry.input));
    assert.equal(result.report !== undefined, entry.report, entry.id);
    if (entry.report) {
      assert.deepEqual(result.problems, [], entry.id);
      assert.deepEqual(result.report?.counts, entry.counts, `${entry.id} counts`);
      assert.deepEqual(
        result.report?.unknowns.map((unknown) => ({
          id: unknown.id,
          status: unknown.status,
          neededEvidence: unknown.neededEvidence,
          evidenceState: unknown.evidence.state,
        })),
        entry.unknowns,
        `${entry.id} unknowns`,
      );
      assert.equal(result.report?.withheld, entry.withheld, `${entry.id} withheld`);
    } else {
      assert.equal(result.report, undefined, entry.id);
      assert.deepEqual(result.problems.map((problem) => problem.code), entry.codes, `${entry.id} codes`);
      assert.deepEqual(result.problems.map((problem) => problem.path), entry.paths, `${entry.id} paths`);
      if (entry.pos !== undefined) assert.deepEqual(result.problems[0]?.pos, entry.pos, `${entry.id} position`);
    }
  }
});

test("#1641 the installed package writes the checked-in JSON and HTML bytes", () => {
  const baseline = unknowns.createUnknownEvidenceMap(input("baseline-input.json")).report;
  const current = unknowns.createUnknownEvidenceMap(input("current-input.json")).report;
  assert.ok(baseline !== undefined && current !== undefined);
  assert.equal(unknowns.unknownEvidenceJson(baseline), copied("baseline-report.json"));
  assert.equal(unknowns.unknownEvidenceJson(current), copied("current-report.json"));
  assert.equal(unknowns.unknownEvidenceHtml(current), copied("current-report.html"));
});

test("#1641 an unknown resolves only when verified evidence arrives for the same snapshot", () => {
  const baseline = unknowns.createUnknownEvidenceMap(input("baseline-input.json")).report;
  const current = unknowns.createUnknownEvidenceMap(input("current-input.json")).report;
  assert.ok(baseline !== undefined && current !== undefined);
  const earlier = new Map(baseline.unknowns.map((unknown) => [unknown.id, unknown]));
  const later = new Map(current.unknowns.map((unknown) => [unknown.id, unknown]));
  assert.equal(earlier.get("install-offline")?.status, "open");
  assert.equal(earlier.get("install-offline")?.evidence.state, "unknown");
  assert.equal(later.get("install-offline")?.status, "resolved");
  assert.equal(later.get("install-offline")?.evidence.state, "verified");
  assert.equal(later.get("windows-supported")?.status, "open");
  assert.equal(later.get("windows-supported")?.evidence.state, "invalid");
  assert.equal(later.get("telemetry-default")?.status, "open");
  assert.equal(later.get("telemetry-default")?.evidence.state, "missing");
});

test("#1641 the installed package reconciles the two snapshots and keeps the private unknown out", () => {
  const baseline = unknowns.createUnknownEvidenceMap(input("baseline-input.json")).report;
  const current = unknowns.createUnknownEvidenceMap(input("current-input.json")).report;
  assert.ok(baseline !== undefined && current !== undefined);
  const comparison = unknowns.reconcileUnknownEvidenceMaps(baseline, current);
  assert.deepEqual(comparison, JSON.parse(copied("reconciliation.json")) as UnknownEvidenceComparison);
  const json = unknowns.unknownEvidenceJson(current);
  const html = unknowns.unknownEvidenceHtml(current);
  for (const secret of ["internal-rollout", "internal/rollout.md", "internal.example.org", "The internal rollout date stays private.", "evidence-internal"]) {
    assert.equal(json.includes(secret), false, `${secret} never reaches the JSON`);
    assert.equal(html.includes(secret), false, `${secret} never reaches the HTML`);
  }
});
