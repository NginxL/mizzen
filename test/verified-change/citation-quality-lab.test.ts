/**
 * `acc-030-citation-quality-lab` on the compiled package: `tsc` builds the package into a temporary folder, the
 * checked-in fixtures are copied to a clean project outside the repository, and the case imports
 * `evals/citation-quality.js` from the artifact as a consumer does. The plausible bad-citation answer is rejected at
 * zero percent, the mixed report's bytes are the checked-in ones, and the duplicate answer gives its positioned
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
import type * as CitationModule from "../../src/evals/citation-quality.ts";
import type {
  CitationQualityCitationState,
  CitationQualityClaimStatus,
  CitationQualityInput,
} from "../../src/contracts/citation-quality.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/citation-quality-lab", import.meta.url));

interface ExpectedClaim {
  readonly id: string;
  readonly status: CitationQualityClaimStatus;
  readonly citations: readonly {
    readonly block: string;
    readonly state: CitationQualityCitationState;
    readonly resolved: boolean;
  }[];
}

interface ExpectedAnswer {
  readonly id: string;
  readonly counts: Record<"supported" | "uncited" | "unknown" | "invalid", number>;
  readonly score: { readonly supported: number; readonly claims: number; readonly percent: number };
  readonly claims: readonly ExpectedClaim[];
}

interface ExpectedCase {
  readonly id: string;
  readonly input: string;
  readonly report: boolean;
  readonly snapshot?: string;
  readonly counts?: ExpectedAnswer["counts"] & { readonly answers: number; readonly claims: number; readonly withheld: number };
  readonly score?: ExpectedAnswer["score"];
  readonly answers?: readonly ExpectedAnswer[];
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
let lab: typeof CitationModule;
let contracts: typeof Contracts;

/** Reads one copied input from the clean project. */
function input(name: string): CitationQualityInput {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as CitationQualityInput;
}

/** Reads one copied expected file from the clean project. */
function copied(name: string): string {
  return readFileSync(join(project, name), "utf8");
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "citation-quality-package-"));
  project = mkdtempSync(join(tmpdir(), "citation-quality-project-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  cpSync(FIXTURE, project, { recursive: true });
  lab = (await import(pathToFileURL(join(compiled, "dist", "evals", "citation-quality.js")).href)) as typeof CitationModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => {
  rmSync(compiled, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("#1656 the installed package exposes the citation quality version and builds the report", () => {
  assert.equal(contracts.CITATION_QUALITY_VERSION, 1);
  for (const entry of EXPECTED.cases) {
    const result = lab.createCitationQualityReport(input(entry.input));
    assert.equal(result.report !== undefined, entry.report, entry.id);
    if (entry.report) {
      assert.deepEqual(result.problems, [], entry.id);
      assert.equal(result.report?.snapshot, entry.snapshot, `${entry.id} snapshot`);
      assert.deepEqual(result.report?.counts, entry.counts, `${entry.id} counts`);
      assert.deepEqual(result.report?.score, entry.score, `${entry.id} score`);
      assert.equal(result.report?.withheld, entry.withheld, `${entry.id} withheld`);
      assert.deepEqual(
        result.report?.answers.map((answer) => ({
          id: answer.id,
          counts: answer.counts,
          score: answer.score,
          claims: answer.claims.map((claim) => ({
            id: claim.id,
            status: claim.status,
            citations: claim.citations.map((citation) => ({ block: citation.block, state: citation.state, resolved: citation.resolved })),
          })),
        })),
        entry.answers,
        `${entry.id} answers`,
      );
    } else {
      assert.equal(result.report, undefined, entry.id);
      assert.deepEqual(result.problems.map((problem) => problem.code), entry.codes, `${entry.id} codes`);
      assert.deepEqual(result.problems.map((problem) => problem.path), entry.paths, `${entry.id} paths`);
      if (entry.pos !== undefined) assert.deepEqual(result.problems[0]?.pos, entry.pos, `${entry.id} position`);
    }
  }
});

test("#1656 the installed package writes the checked-in JSON and HTML bytes", () => {
  const result = lab.createCitationQualityReport(input("input.json"));
  assert.ok(result.report !== undefined);
  assert.equal(lab.citationQualityJson(result.report), copied("report.json"));
  assert.equal(lab.citationQualityHtml(result.report), copied("report.html"));
});

test("#1656 the installed package rejects a plausible answer with a bad citation", () => {
  const result = lab.createCitationQualityReport(input("bad-citation-input.json"));
  assert.ok(result.report !== undefined);
  assert.deepEqual(result.report.score, { supported: 0, claims: 2, percent: 0 });
  assert.deepEqual(result.report.answers[0]?.claims.map((claim) => claim.status), ["invalid", "invalid"]);
  assert.match(result.report.answers[0]?.claims[0]?.citations[0]?.reason ?? "", /snap-8/u);
  assert.equal(result.report.answers[0]?.claims[1]?.citations[0]?.state, "missing");
});

test("#1656 a withheld answer never reaches the installed output", () => {
  const result = lab.createCitationQualityReport(input("input.json"));
  assert.ok(result.report !== undefined);
  const json = lab.citationQualityJson(result.report);
  const html = lab.citationQualityHtml(result.report);
  for (const secret of ["answer-internal", "When does the rollout begin?", "internal/rollout.md", "b-private"]) {
    assert.equal(json.includes(secret), false, `${secret} never reaches the JSON`);
    assert.equal(html.includes(secret), false, `${secret} never reaches the HTML`);
  }
});

test("#1656 the duplicate fixture gives its positioned diagnostic", () => {
  const result = lab.createCitationQualityReport(input("duplicate-answer-input.json"));
  assert.equal(result.report, undefined);
  assert.deepEqual(result.problems.map((problem) => [problem.code, problem.path]), [
    ["citation-quality.duplicate-answer", "/answers/1/id"],
  ]);
  assert.deepEqual(result.problems[0]?.pos, { file: "answers.json", line: 5, column: 1, endLine: 5, endColumn: 33 });
});
