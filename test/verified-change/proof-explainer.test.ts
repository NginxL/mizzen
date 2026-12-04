/**
 * `acc-030-proof-explainer` on the compiled package: `tsc` builds the package into a temporary folder, the
 * checked-in fixtures are copied to a clean project outside the repository, and the case imports
 * `verification/explainer.js` from the artifact as a consumer does. A passed check proves, a skipped check is
 * unexecuted, an unrecorded check and a checkless assertion are missing, and the written and JSON results agree.
 * The private assertion and limitation never reach either rendering, and an invalid receipt yields its diagnostic.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";
import type { ProofExplainerCounts, ProofExplainerInput } from "../../src/contracts/proof-explainer.ts";
import type * as ExplainerModule from "../../src/verification/explainer.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/proof-explainer", import.meta.url));

interface ExpectedCase {
  readonly id: string;
  readonly input: string;
  readonly report: boolean;
  readonly counts?: ProofExplainerCounts;
  readonly claims?: readonly { readonly id: string; readonly status: string; readonly check?: string; readonly observed?: string }[];
  readonly limitations?: readonly { readonly id: string; readonly needs?: string }[];
  readonly withheld?: { readonly claims: number; readonly limitations: number };
  readonly codes: readonly string[];
  readonly paths: readonly string[];
}

const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly ExpectedCase[];
};

let compiled: string;
let project: string;
let explainer: typeof ExplainerModule;
let contracts: typeof Contracts;

/** Reads one copied input from the clean project. */
function input(name: string): ProofExplainerInput {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as ProofExplainerInput;
}

/** The claim ids and statuses the Markdown page prints. */
function markdownClaims(text: string): string[] {
  const section = text.split("## Claims")[1]?.split("## Limitations")[0] ?? "";
  return [...section.matchAll(/^### `([^`]+)` — (\w+)$/gmu)].map((match) => `${match[1]} ${match[2]}`);
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "proof-explainer-package-"));
  project = mkdtempSync(join(tmpdir(), "proof-explainer-project-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  cpSync(FIXTURE, project, { recursive: true });
  explainer = (await import(pathToFileURL(join(compiled, "dist", "verification", "explainer.js")).href)) as typeof ExplainerModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => {
  rmSync(compiled, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("#1672 the installed package exposes the proof-explainer version", () => {
  assert.equal(contracts.PROOF_EXPLAINER_VERSION, 1);
});

test("#1672 the installed builder explains every fixture case and reports every positioned diagnostic", () => {
  for (const entry of EXPECTED.cases) {
    const result = explainer.createProofExplainer(input(entry.input));
    assert.equal(result.explainer !== undefined, entry.report, entry.id);
    if (!entry.report) {
      assert.equal(result.explainer, undefined, entry.id);
      assert.deepEqual(result.problems.map((problem) => problem.code), entry.codes, `${entry.id} codes`);
      assert.deepEqual(result.problems.map((problem) => problem.path), entry.paths, `${entry.id} paths`);
      continue;
    }
    assert.deepEqual(result.problems, [], entry.id);
    const report = result.explainer;
    assert.ok(report !== undefined);
    assert.deepEqual(report.counts, entry.counts, `${entry.id} counts`);
    assert.deepEqual(
      report.claims.map((claim) => ({ id: claim.id, status: claim.status, check: claim.check, observed: claim.observed })),
      entry.claims?.map((claim) => ({ id: claim.id, status: claim.status, check: claim.check, observed: claim.observed })),
      `${entry.id} claims`,
    );
    assert.deepEqual(report.limitations.map((limitation) => ({ id: limitation.id, needs: limitation.needs })), entry.limitations, `${entry.id} limitations`);
    assert.equal(report.counts.withheldClaims, entry.withheld?.claims, `${entry.id} withheld claims`);
    assert.equal(report.counts.withheldLimitations, entry.withheld?.limitations, `${entry.id} withheld limitations`);
  }
});

test("#1672 the installed package writes the checked-in JSON and Markdown, and they agree", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "explained");
  assert.ok(entry?.report === true);
  const report = explainer.createProofExplainer(input(entry.input)).explainer;
  assert.ok(report !== undefined);
  const json = explainer.proofExplainerJson(report);
  const markdown = explainer.proofExplainerMarkdown(report);
  assert.equal(json, readFileSync(join(project, "explainer.json"), "utf8"));
  assert.equal(markdown, readFileSync(join(project, "explainer.md"), "utf8"));
  assert.deepEqual(markdownClaims(markdown), report.claims.map((claim) => `${claim.id} ${claim.status}`));
  assert.ok(json.endsWith("\n"));
});

test("#1672 a missing and an unexecuted check are stated, never read as proved", () => {
  const report = explainer.createProofExplainer(input("input.json")).explainer;
  assert.ok(report !== undefined);
  const byId = new Map(report.claims.map((claim) => [claim.id, claim]));
  assert.equal(byId.get("install-offline")?.status, "proved");
  assert.equal(byId.get("windows-supported")?.status, "failed");
  assert.equal(byId.get("bundle-size")?.status, "unexecuted");
  assert.equal(byId.get("bundle-size")?.observed, "skipped");
  assert.equal(byId.get("telemetry-default")?.status, "missing");
  assert.equal(byId.get("docs-example")?.status, "missing");
  assert.equal(report.counts.proved, 1);
  assert.match(explainer.proofExplainerMarkdown(report), /Claims: 1 proved, 1 failed, 2 missing, 1 unexecuted/u);
});

test("#1672 an invalid receipt fails the installed case with its observed diagnostic", () => {
  const result = explainer.createProofExplainer(input("invalid-receipt-input.json"));
  assert.equal(result.explainer, undefined);
  assert.deepEqual(result.problems.map((problem) => [problem.code, problem.path]), [["proof-explainer.receipt", "/receipt"]]);
  assert.match(result.problems[0]?.message ?? "", /hashes to its own id/u);
});

test("#1672 the installed package keeps a withheld claim and limitation out of both renderings", () => {
  const report = explainer.createProofExplainer(input("input.json")).explainer;
  assert.ok(report !== undefined);
  for (const text of [explainer.proofExplainerJson(report), explainer.proofExplainerMarkdown(report)]) {
    for (const secret of ["private-rollout", "windows-arm", "The internal rollout is complete.", "Windows ARM is untested."]) {
      assert.equal(text.includes(secret), false, `${secret} stays out`);
    }
  }
});
