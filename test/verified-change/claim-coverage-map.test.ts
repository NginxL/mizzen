/**
 * `acc-030-claim-coverage-map` on the compiled package: `tsc` builds the package into a temporary folder, the
 * checked-in fixtures are copied to a clean project outside the repository, and the case imports `evidence/coverage.js`
 * from the artifact as a consumer does. Only the verified citation raises coverage; a broken or uncited claim stays
 * unknown, a private claim is withheld, and the duplicate-claim fixture gives its positioned diagnostic.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";
import type * as CoverageModule from "../../src/evidence/coverage.ts";
import type { ClaimCoverageCounts, ClaimCoverageInput, ClaimCoverageStatus } from "../../src/contracts/claim-coverage.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/claim-coverage-map", import.meta.url));

interface ExpectedCase {
  readonly id: string;
  readonly input: string;
  readonly report: boolean;
  readonly counts?: ClaimCoverageCounts;
  readonly claims?: readonly { readonly id: string; readonly status: ClaimCoverageStatus }[];
  readonly withheld?: number;
  readonly codes: readonly string[];
  readonly paths: readonly string[];
  readonly pos?: ClaimCoverageInput["claims"][number]["span"];
}

const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly ExpectedCase[];
};

let compiled: string;
let project: string;
let coverage: typeof CoverageModule;
let contracts: typeof Contracts;

/** Reads one copied input from the clean project. */
function input(name: string): ClaimCoverageInput {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as ClaimCoverageInput;
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "claim-coverage-package-"));
  project = mkdtempSync(join(tmpdir(), "claim-coverage-project-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  cpSync(FIXTURE, project, { recursive: true });
  coverage = (await import(pathToFileURL(join(compiled, "dist", "evidence", "coverage.js")).href)) as typeof CoverageModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => {
  rmSync(compiled, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("#1638 the installed package maps claims to verified evidence and positioned spans", () => {
  assert.equal(contracts.CLAIM_COVERAGE_VERSION, 1);
  for (const entry of EXPECTED.cases) {
    const result = coverage.createClaimCoverage(input(entry.input));
    assert.equal(result.report !== undefined, entry.report, entry.id);
    if (entry.report) {
      assert.deepEqual(result.problems, [], entry.id);
      assert.deepEqual(result.report?.counts, entry.counts, `${entry.id} counts`);
      assert.deepEqual(
        result.report?.claims.map((claim) => ({ id: claim.id, status: claim.status })),
        entry.claims?.map((claim) => ({ id: claim.id, status: claim.status })),
        `${entry.id} claims`,
      );
      assert.equal(result.report?.withheld, entry.withheld, `${entry.id} withheld`);
      assert.ok(result.report?.claims.every((claim) => claim.span.file !== "" && claim.span.line >= 1), `${entry.id} spans`);
    } else {
      assert.equal(result.report, undefined, entry.id);
      assert.deepEqual(result.problems.map((problem) => problem.code), entry.codes, `${entry.id} codes`);
      assert.deepEqual(result.problems.map((problem) => problem.path), entry.paths, `${entry.id} paths`);
      if (entry.pos !== undefined) assert.deepEqual(result.problems[0]?.pos, entry.pos, `${entry.id} position`);
    }
  }
});

test("the installed package writes the checked-in JSON and HTML bytes", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "mixed");
  assert.ok(entry?.report === true);
  const result = coverage.createClaimCoverage(input(entry.input));
  assert.ok(result.report !== undefined);
  assert.equal(coverage.claimCoverageJson(result.report), readFileSync(join(project, "report.json"), "utf8"));
  assert.equal(coverage.claimCoverageHtml(result.report), readFileSync(join(project, "report.html"), "utf8"));
});

test("a broken citation and an uncited claim never raise coverage", () => {
  const result = coverage.createClaimCoverage(input("input.json"));
  assert.ok(result.report !== undefined);
  const covered = result.report.claims.filter((claim) => claim.status === "covered");
  assert.equal(covered.length, 1);
  assert.equal(covered[0]?.id, "install-supported");
  assert.equal(result.report.counts.percent, 33.33);
  const broken = result.report.claims.find((claim) => claim.id === "windows-supported");
  assert.equal(broken?.status, "unknown");
  assert.deepEqual(broken?.citations.map((citation) => [citation.state, citation.resolved]), [["invalid", false]]);
  const uncited = result.report.claims.find((claim) => claim.id === "telemetry-default");
  assert.equal(uncited?.status, "unknown");
  assert.deepEqual(uncited?.citations, []);
});

test("the installed package keeps a withheld claim out of both renderings", () => {
  const result = coverage.createClaimCoverage(input("input.json"));
  assert.ok(result.report !== undefined);
  const json = coverage.claimCoverageJson(result.report);
  const html = coverage.claimCoverageHtml(result.report);
  for (const secret of ["internal-rollout", "internal/rollout.md", "evidence-internal", "file:///Users/example/private"]) {
    assert.equal(json.includes(secret), false, `${secret} never reaches the JSON`);
    assert.equal(html.includes(secret), false, `${secret} never reaches the HTML`);
  }
});
