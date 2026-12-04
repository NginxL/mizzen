/**
 * The Public Proof Explainer builder: only a passed receipt check proves an assertion, a failed check fails, a
 * skipped or unrun check is unexecuted, and an unrecorded or absent check is missing. A limitation stays explicit.
 * The public filter keeps private statements out of both renderings, the two renderings agree, and every shape fault
 * is reported at its JSON Pointer.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ProofExplainerClaimStatus, ProofExplainerInput } from "../src/contracts/proof-explainer.ts";
import { createProofExplainer, proofExplainerJson, proofExplainerMarkdown } from "../src/verification/explainer.ts";
import { createVerificationReceipt } from "../src/verification/receipt.ts";

const FIXTURES = fileURLToPath(new URL("./fixtures/verified-change/proof-explainer/", import.meta.url));

const receipt = createVerificationReceipt({
  subject: { kind: "check", id: "explainer-demo", snapshot: "snap-4" },
  proofs: [{ id: "proof-check", kind: "check", ref: "proofs/check.json", content: "proof\n" }],
  checks: [
    { id: "bundle", status: "skipped", output: "skipped\n" },
    { id: "extra", status: "unrun", output: "unrun\n" },
    { id: "install", status: "passed", output: "passed\n" },
    { id: "windows", status: "failed", output: "failed\n" },
  ],
  required: ["install"],
}).receipt;
assert.ok(receipt !== undefined);

const BASE: ProofExplainerInput = {
  version: 1,
  receipt,
  public: ["bundle", "docs", "install", "node-22", "unrun", "windows"],
  assertions: [
    { id: "bundle", statement: "The bundle stays small.", check: "bundle" },
    { id: "docs", statement: "The examples run." },
    { id: "install", statement: "Install works offline.", check: "install" },
    { id: "private-claim", statement: "secret internal rollout", check: "install" },
    { id: "unrun", statement: "The extra check ran.", check: "extra" },
    { id: "windows", statement: "Windows is supported.", check: "windows" },
  ],
  limitations: [
    { id: "node-22", statement: "Node 22 is untested.", needs: "an install check." },
    { id: "private-limit", statement: "secret limitation" },
  ],
};

/** Clones the base input and applies one fault. */
function mutate(change: (value: Record<string, unknown>) => void): ProofExplainerInput {
  const value = structuredClone(BASE) as unknown as Record<string, unknown>;
  change(value);
  return value as unknown as ProofExplainerInput;
}

/** The problems one mutated input reports, as `code pointer` pairs. */
function faults(change: (value: Record<string, unknown>) => void): string[] {
  return createProofExplainer(mutate(change)).problems.map((problem) => `${problem.code} ${problem.path}`);
}

/** The claim ids and statuses the Markdown page prints. */
function markdownClaims(text: string): string[] {
  const section = text.split("## Claims")[1]?.split("## Limitations")[0] ?? "";
  return [...section.matchAll(/^### `([^`]+)` — (\w+)$/gmu)].map((match) => `${match[1]} ${match[2]}`);
}

/** The limitation ids the Markdown page prints. */
function markdownLimitations(text: string): string[] {
  const section = text.split("## Limitations")[1] ?? "";
  return [...section.matchAll(/^### `([^`]+)`$/gmu)].map((match) => match[1]!);
}

test("each status is derived from the recorded receipt check, never declared", () => {
  const result = createProofExplainer(BASE);
  assert.deepEqual(result.problems, []);
  const explainer = result.explainer;
  assert.ok(explainer !== undefined);
  assert.equal(explainer.format, "mizzen-proof-explainer");
  assert.deepEqual(
    explainer.claims.map((claim) => [claim.id, claim.status, claim.observed]),
    [
      ["bundle", "unexecuted", "skipped"],
      ["docs", "missing", undefined],
      ["install", "proved", "passed"],
      ["unrun", "unexecuted", "unrun"],
      ["windows", "failed", "failed"],
    ],
  );
  assert.deepEqual(explainer.receipt, {
    id: receipt.id,
    subject: { kind: "check", id: "explainer-demo", snapshot: "snap-4" },
    checks: { passed: 1, total: 4 },
  });
  assert.deepEqual(explainer.counts, {
    claims: 5,
    proved: 1,
    failed: 1,
    missing: 1,
    unexecuted: 2,
    limitations: 1,
    withheldClaims: 1,
    withheldLimitations: 1,
  });
});

test("a passed check is the only status that proves, and a limitation is never upgraded", () => {
  const explainer = createProofExplainer(BASE).explainer;
  assert.ok(explainer !== undefined);
  const statuses: ProofExplainerClaimStatus[] = explainer.claims.map((claim) => claim.status);
  assert.equal(statuses.filter((status) => status === "proved").length, 1);
  assert.deepEqual(explainer.limitations, [{ id: "node-22", statement: "Node 22 is untested.", needs: "an install check." }]);
});

test("the output is sorted by id whatever order the caller supplies", () => {
  const forward = createProofExplainer(BASE).explainer;
  const reversed = createProofExplainer({
    ...BASE,
    assertions: [...BASE.assertions].reverse(),
    limitations: [...BASE.limitations].reverse(),
    public: [...BASE.public].reverse(),
  }).explainer;
  assert.ok(forward !== undefined && reversed !== undefined);
  assert.equal(proofExplainerJson(forward), proofExplainerJson(reversed));
  assert.equal(proofExplainerMarkdown(forward), proofExplainerMarkdown(reversed));
});

test("the written and JSON results agree on every claim and limitation", () => {
  const explainer = createProofExplainer(BASE).explainer;
  assert.ok(explainer !== undefined);
  const markdown = proofExplainerMarkdown(explainer);
  assert.deepEqual(
    markdownClaims(markdown),
    explainer.claims.map((claim) => `${claim.id} ${claim.status}`),
  );
  assert.deepEqual(markdownLimitations(markdown), explainer.limitations.map((limitation) => limitation.id));
  assert.match(markdown, /Receipt checks: 1 of 4 passed/u);
  assert.match(markdown, /Claims: 1 proved, 1 failed, 1 missing, 2 unexecuted/u);
  assert.match(markdown, /Withheld: claims 1, limitations 1/u);
});

test("a withheld claim or limitation reaches neither rendering", () => {
  const explainer = createProofExplainer(BASE).explainer;
  assert.ok(explainer !== undefined);
  for (const text of [proofExplainerJson(explainer), proofExplainerMarkdown(explainer)]) {
    for (const secret of ["private-claim", "private-limit", "secret internal rollout", "secret limitation"]) {
      assert.equal(text.includes(secret), false, `${secret} stays out`);
    }
  }
});

test("an unreadable receipt backs nothing", () => {
  const result = createProofExplainer({ ...BASE, receipt: { ...receipt, id: "0".repeat(64) } });
  assert.equal(result.explainer, undefined);
  assert.deepEqual(result.problems.map((problem) => [problem.code, problem.path]), [["proof-explainer.receipt", "/receipt"]]);
});

test("every shape fault is reported at its pointer", () => {
  assert.deepEqual(
    createProofExplainer(null as unknown as ProofExplainerInput).problems.map((problem) => [problem.code, problem.path]),
    [["proof-explainer.version", ""]],
  );
  const cases: readonly [string, (value: Record<string, unknown>) => void][] = [
    ["proof-explainer.unknown-key /extra", (value) => { value.extra = true; }],
    ["proof-explainer.version /version", (value) => { value.version = 2; }],
    ["proof-explainer.type /assertions", (value) => { value.assertions = "none"; value.public = []; }],
    ["proof-explainer.assertion /assertions/0", (value) => { (value.assertions as unknown[])[0] = "none"; value.public = []; }],
    ["proof-explainer.assertion /assertions/0/id", (value) => { (value.assertions as { id: string }[])[0]!.id = ""; value.public = []; }],
    ["proof-explainer.assertion /assertions/0/statement", (value) => { delete (value.assertions as { statement?: string }[])[0]!.statement; value.public = []; }],
    ["proof-explainer.assertion /assertions/0/check", (value) => { (value.assertions as { check: string }[])[0]!.check = ""; value.public = []; }],
    ["proof-explainer.type /limitations", (value) => { value.limitations = {}; value.public = []; }],
    ["proof-explainer.limitation /limitations/0", (value) => { (value.limitations as unknown[])[0] = 7; value.public = []; }],
    ["proof-explainer.limitation /limitations/0/id", (value) => { (value.limitations as { id: string }[])[0]!.id = 7 as unknown as string; value.public = []; }],
    ["proof-explainer.limitation /limitations/0/statement", (value) => { (value.limitations as { statement: string }[])[0]!.statement = ""; value.public = []; }],
    ["proof-explainer.limitation /limitations/0/needs", (value) => { (value.limitations as { needs: string }[])[0]!.needs = ""; value.public = []; }],
    ["proof-explainer.type /public", (value) => { value.public = "all"; }],
    ["proof-explainer.type /public/0", (value) => { (value.public as unknown[])[0] = 1; }],
    ["proof-explainer.duplicate-public /public/1", (value) => { (value.public as unknown[])[1] = "bundle"; }],
    ["proof-explainer.unknown-public /public/0", (value) => { (value.public as unknown[])[0] = "future-claim"; }],
    ["proof-explainer.duplicate-id /assertions/1/id", (value) => { (value.assertions as { id: string }[])[1]!.id = "bundle"; value.public = []; }],
    ["proof-explainer.duplicate-id /limitations/1/id", (value) => { (value.limitations as { id: string }[])[1]!.id = "bundle"; }],
  ];
  for (const [expected, change] of cases) assert.deepEqual(faults(change), [expected]);
});

test("problems are sorted by pointer even when the input names them out of order", () => {
  const result = createProofExplainer(mutate((value) => {
    value.zzz = true;
    value.version = 2;
  }));
  assert.deepEqual(result.problems.map((problem) => problem.path), ["/version", "/zzz"]);
});

test("the checked-in explanation is the fixture's pinned JSON and Markdown", () => {
  const input = JSON.parse(readFileSync(join(FIXTURES, "input.json"), "utf8")) as ProofExplainerInput;
  const explainer = createProofExplainer(input).explainer;
  assert.ok(explainer !== undefined);
  assert.equal(proofExplainerJson(explainer), readFileSync(join(FIXTURES, "explainer.json"), "utf8"));
  assert.equal(proofExplainerMarkdown(explainer), readFileSync(join(FIXTURES, "explainer.md"), "utf8"));
});

test("an explanation with nothing public still states the withheld totals", () => {
  const explainer = createProofExplainer({ ...BASE, public: [] }).explainer;
  assert.ok(explainer !== undefined);
  const markdown = proofExplainerMarkdown(explainer);
  assert.equal(markdown.includes("## Claims"), false);
  assert.equal(markdown.includes("## Limitations"), false);
  assert.match(markdown, /Claims: 0 proved, 0 failed, 0 missing, 0 unexecuted/u);
  assert.match(markdown, /Withheld: claims 6, limitations 2/u);
});

test("a limitation without needs renders without a needs line and keeps one Markdown line per statement", () => {
  const explainer = createProofExplainer({
    version: 1,
    receipt,
    public: ["node-22"],
    assertions: [],
    limitations: [{ id: "node-22", statement: "Node 22 is\nuntested." }],
  }).explainer;
  assert.ok(explainer !== undefined);
  const markdown = proofExplainerMarkdown(explainer);
  assert.match(markdown, /Node 22 is untested\./u);
  assert.equal(markdown.includes("Needs:"), false);
  assert.equal(markdown.includes("## Claims"), false);
  assert.deepEqual(markdownLimitations(markdown), ["node-22"]);
});
