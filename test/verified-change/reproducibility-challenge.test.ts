/**
 * `acc-030-reproducibility-challenge` on the compiled package: `tsc` builds the package into a temporary folder, the
 * checked-in fixtures are copied to a clean project outside the repository, and the case imports
 * `reproduce/comparison.js` from the artifact as a consumer does. Two isolated builds compare as reproduced, a changed
 * pinned input and a changed host time zone are attributed to their category, a private differing path is withheld,
 * and the invalid fixture gives its positioned diagnostics.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as ComparisonModule from "../../src/reproduce/comparison.ts";
import type * as Contracts from "../../src/contracts/index.ts";
import type { ReproducibilityComparisonInput } from "../../src/contracts/reproducibility.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/reproducibility-challenge", import.meta.url));

const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly {
    readonly id: string;
    readonly input: string;
    readonly verdict?: "reproduced" | "diverged";
    readonly receipts?: readonly { readonly id: string; readonly receipt: string; readonly outputs: string }[];
    readonly first?: { readonly category: string; readonly path: string; readonly before?: string; readonly after?: string };
    readonly withheld?: number;
    readonly hidden?: readonly string[];
    readonly codes: readonly string[];
    readonly paths: readonly string[];
  }[];
};

let compiled: string;
let project: string;
let comparison: typeof ComparisonModule;
let contracts: typeof Contracts;

/** Reads one copied input from the clean project. */
function input(name: string): ReproducibilityComparisonInput {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as ReproducibilityComparisonInput;
}

/** Reads one copied expected file from the clean project. */
function copied(name: string): string {
  return readFileSync(join(project, name), "utf8");
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "reproducibility-package-"));
  project = mkdtempSync(join(tmpdir(), "reproducibility-project-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  cpSync(FIXTURE, project, { recursive: true });
  comparison = (await import(pathToFileURL(join(compiled, "dist", "reproduce", "comparison.js")).href)) as typeof ComparisonModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => {
  rmSync(compiled, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("#1667 the installed package exposes the reproducibility comparison version", () => {
  assert.equal(contracts.REPRODUCIBILITY_COMPARISON_VERSION, 1);
});

test("#1667 the installed package writes the checked-in comparison and HTML bytes", () => {
  const result = comparison.createReproducibilityComparison(input("input.json"));
  assert.deepEqual(result.problems, []);
  assert.equal(result.report?.verdict, "reproduced");
  assert.equal(comparison.reproducibilityComparisonJson(result.report!), copied("comparison.json"));
  assert.equal(comparison.reproducibilityComparisonHtml(result.report!), copied("comparison.html"));
  const pinned = EXPECTED.cases.find((entry) => entry.id === "reproduced")!;
  assert.deepEqual(result.report?.builds, pinned.receipts);
});

test("#1667 the installed package attributes a changed pinned input to inputs", () => {
  const pinned = EXPECTED.cases.find((entry) => entry.id === "diverged-input")!;
  const result = comparison.createReproducibilityComparison(input(pinned.input));
  assert.deepEqual(result.problems, []);
  assert.equal(result.report?.verdict, "diverged");
  assert.deepEqual(result.report?.first, pinned.first);
  assert.equal(result.report?.withheld, pinned.withheld);
  assert.equal(result.report?.differences.some((difference) => difference.category === "outputs"), true);
  assert.match(result.report!.reason, /inputs at/);
});

test("#1667 the installed package attributes a changed host time zone to the environment", () => {
  const pinned = EXPECTED.cases.find((entry) => entry.id === "diverged-environment")!;
  const result = comparison.createReproducibilityComparison(input(pinned.input));
  assert.equal(result.report?.verdict, "diverged");
  assert.deepEqual(result.report?.first, pinned.first);
  assert.equal(result.report?.differences[0]?.path, "timezone");
});

test("#1667 the installed package withholds a private differing path", () => {
  const result = comparison.createReproducibilityComparison(input("input-diverged.json"));
  const json = comparison.reproducibilityComparisonJson(result.report!);
  const html = comparison.reproducibilityComparisonHtml(result.report!);
  for (const secret of ["private/plan/index.html", "output-private-diverged"]) {
    assert.equal(json.includes(secret), false);
    assert.equal(html.includes(secret), false);
  }
  assert.equal(result.report?.withheld, 1);
});

test("#1667 the installed package reports the invalid fixture diagnostics", () => {
  const pinned = EXPECTED.cases.find((entry) => entry.id === "invalid-input")!;
  const result = comparison.createReproducibilityComparison(input(pinned.input));
  assert.equal(result.report, undefined);
  assert.deepEqual(result.problems.map((problem) => problem.code), pinned.codes);
  assert.deepEqual(result.problems.map((problem) => problem.path), pinned.paths);
});

test("#1667 the installed package gives byte-identical output across two runs", () => {
  const first = comparison.reproducibilityComparisonJson(comparison.createReproducibilityComparison(input("input.json")).report!);
  const second = comparison.reproducibilityComparisonJson(comparison.createReproducibilityComparison(input("input.json")).report!);
  assert.equal(first, second);
});
