// acc-030-verified-diff-share-2: the builder reads the checked-in snapshots, gives the pinned canonical report and
// page, keeps private paths out, reports an unchanged section list, and marks a change incomplete when its evidence is
// removed. Every refused variant points at the value that produced it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  VerifiedDiffShareInput,
  VerifiedDiffShareProblem,
  VerifiedDiffShareReport,
} from "../src/contracts/verification.ts";
import { canonicalJson, sha256 } from "../src/data/lock.ts";
import { createVerifiedDiffShare, verifiedDiffShareHtml, verifiedDiffShareJson } from "../src/diff/verified-share.ts";
import { createVerificationReceipt } from "../src/verification/receipt.ts";
import { parseChangeEnvelope } from "../src/verified-change/envelope.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/verified-diff-share/", import.meta.url));

/** Reads one checked-in fixture. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** The fixture shape with its readonly contract marks removed, for deliberate mutations. */
interface MutableInput {
  version: number;
  change: {
    source: { path: string; span?: { file: string; line: number; column: number; endLine: number; endColumn: number } };
    evidence: { id: string; ref: string; snapshot: string }[];
    target: { id: string; files: Record<string, string> };
  };
  base: Record<string, string>;
  target: Record<string, string>;
  receipts: { checks: { status: string }[] }[];
  links: { path: string; evidence: string[]; receipts: string[] }[];
  public: string[];
}

/** A deep copy so one test cannot change another's input. */
function copy(input: VerifiedDiffShareInput): MutableInput {
  return JSON.parse(JSON.stringify(input)) as MutableInput;
}

/** Problems reduced to the pairs a release gate observes. */
function observed(problems: readonly VerifiedDiffShareProblem[]): readonly { path: string; code: string }[] {
  return problems.map(({ path, code }) => ({ path, code }));
}

/** Builds and asserts success, then returns the report. */
function build(input: VerifiedDiffShareInput): VerifiedDiffShareReport {
  const result = createVerifiedDiffShare(input);
  assert.deepEqual(result.problems, []);
  assert.ok(result.report !== undefined);
  return result.report;
}

/** One changed Markdown file wrapped in a valid envelope, receipt, link, and public selection. */
function singleFile(before: string, after: string): VerifiedDiffShareInput {
  const base = { "docs/page.md": before };
  const target = { "docs/page.md": after };
  const baseFiles = { "docs/page.md": sha256(before) };
  const targetFiles = { "docs/page.md": sha256(after) };
  const targetId = sha256(canonicalJson({ files: targetFiles }));
  const parsed = parseChangeEnvelope({
    version: 1,
    source: {
      repository: { id: "velella-sh-mizzen", commit: "0123456789abcdef0123456789abcdef01234567", build: "5".repeat(64) },
      path: "docs/page.md",
    },
    base: { files: baseFiles },
    target: { files: targetFiles },
    scope: { pages: [], blocks: [], symbols: [], records: [], files: ["docs/page.md"] },
    evidence: [{ id: "ev-page", ref: "docs/page.md", snapshot: targetId }],
    acceptance: [{ id: "page-check", statement: "The page is checked.", check: "installed-package", evidence: ["ev-page"] }],
  });
  assert.deepEqual(parsed.problems, []);
  const withSnapshot = parsed;
  const receipt = createVerificationReceipt({
    subject: { kind: "check", id: "page-check", snapshot: withSnapshot.envelope!.target.id },
    proofs: [{ id: "check-report", kind: "check", ref: "proofs/check.json", content: '{"status":"passed"}\n' }],
    checks: [{ id: "installed-package", status: "passed", output: "installed-package: passed\n" }],
    required: ["installed-package"],
  });
  assert.ok(receipt.receipt !== undefined);
  return {
    version: 1,
    change: withSnapshot.envelope!,
    base,
    target,
    receipts: [receipt.receipt],
    links: [{ path: "docs/page.md", evidence: ["ev-page"], receipts: [receipt.receipt.id] }],
    public: ["docs/page.md"],
  };
}

test("#1632 the checked-in fixture gives the pinned JSON and HTML bytes, whatever order the input arrives in", () => {
  const input = fixture<VerifiedDiffShareInput>("input.json");
  const expected = fixture<{ reportId: string; report: string; html: string }>("expected.json");
  const report = build(input);

  assert.equal(report.id, expected.reportId);
  assert.equal(verifiedDiffShareJson(report), readFileSync(join(DIR, expected.report), "utf8"));
  assert.equal(verifiedDiffShareHtml(report), readFileSync(join(DIR, expected.html), "utf8"));

  const shuffled = copy(input);
  shuffled.receipts = [...shuffled.receipts].reverse();
  shuffled.links = [...shuffled.links].reverse().map((link) => ({ ...link, evidence: [...link.evidence].reverse(), receipts: [...link.receipts].reverse() }));
  shuffled.public = [...shuffled.public].reverse();
  shuffled.base = Object.fromEntries(Object.entries(shuffled.base).reverse());
  shuffled.target = Object.fromEntries(Object.entries(shuffled.target).reverse());
  assert.equal(verifiedDiffShareJson(build(shuffled as unknown as VerifiedDiffShareInput)), verifiedDiffShareJson(report), "order never changes the canonical report");
  assert.equal(verifiedDiffShareHtml(build(shuffled as unknown as VerifiedDiffShareInput)), verifiedDiffShareHtml(report), "order never changes the page");
});

test("#1632 the report links each change to its source and receipt, lists unchanged sections, and withholds private paths", () => {
  const report = build(fixture<VerifiedDiffShareInput>("input.json"));
  assert.equal(report.complete, true);
  assert.deepEqual(report.changes.map((entry) => entry.path), ["assets/logo.svg", "docs/guide/install.md", "docs/guide/legacy.md", "docs/guide/new.md"]);
  assert.deepEqual(report.changes.map((entry) => entry.kind), ["changed", "changed", "removed", "added"]);

  const install = report.changes.find((entry) => entry.path === "docs/guide/install.md")!;
  assert.deepEqual(install.source, { path: "docs/guide/install.md", span: { file: "docs/guide/install.md", line: 3, column: 1, endLine: 9, endColumn: 1 } });
  assert.deepEqual(install.sections.map((section) => `${section.kind}:${section.heading}`), ["added:Upgrade", "changed:Options"]);
  assert.deepEqual(install.unchangedSections, ["Install"]);
  assert.deepEqual(install.evidence.map((entry) => entry.id), ["ev-install"]);
  assert.equal(install.receipts.length, 1);

  const asset = report.changes.find((entry) => entry.path === "assets/logo.svg")!;
  assert.deepEqual(asset.sections, [], "a non-Markdown file is compared by hash only");
  assert.deepEqual(report.unchanged, [{ path: "docs/guide/usage.md", hash: report.unchanged[0]!.hash }]);
  assert.equal(report.withheld, 1);

  const json = verifiedDiffShareJson(report);
  const html = verifiedDiffShareHtml(report);
  for (const text of [json, html]) {
    assert.ok(!text.includes("docs/private/notes.md"));
    assert.ok(!text.includes("ev-private"));
    assert.ok(!text.includes("/Users/"));
  }
  assert.match(html, /href="docs\/guide\/install\.md#L3"/u);
  assert.match(html, /id="receipt-/u);
});

test("#1632 removing a change's evidence marks the report incomplete instead of verified", () => {
  const expected = fixture<{ incomplete: { reportId: string; report: string; missing: readonly string[] } }>("expected.json");
  const report = build(fixture<VerifiedDiffShareInput>("incomplete.json"));
  assert.equal(report.complete, false);
  assert.equal(report.id, expected.incomplete.reportId);
  const install = report.changes.find((entry) => entry.path === "docs/guide/install.md")!;
  assert.equal(install.complete, false);
  assert.deepEqual(install.missing, expected.incomplete.missing);
  assert.equal(verifiedDiffShareJson(report), readFileSync(join(DIR, expected.incomplete.report), "utf8"));
  assert.match(verifiedDiffShareHtml(report), /class="status incomplete"/u);
  assert.match(verifiedDiffShareHtml(report), /Incomplete: <code>evidence<\/code>/u);
});

test("#1632 an evidence reference outside the public surface is omitted and marks the change incomplete", () => {
  const input = copy(fixture<VerifiedDiffShareInput>("input.json"));
  input.change.evidence = [
    ...input.change.evidence,
    { id: "ev-absolute", ref: "/Users/armin/secret.md", snapshot: input.change.target.id },
    { id: "ev-credentials", ref: "https://user:pass@example.com/report.json", snapshot: input.change.target.id },
    { id: "ev-bad-url", ref: "https://[", snapshot: input.change.target.id },
  ];
  const link = input.links.find((entry) => entry.path === "docs/guide/install.md")!;
  link.evidence = ["ev-absolute", "ev-credentials", "ev-bad-url"];
  const report = build(input as unknown as VerifiedDiffShareInput);
  const install = report.changes.find((entry) => entry.path === "docs/guide/install.md")!;
  assert.deepEqual(install.evidence, []);
  assert.deepEqual(install.missing, ["evidence:ev-absolute", "evidence:ev-bad-url", "evidence:ev-credentials"]);
  const text = verifiedDiffShareJson(report) + verifiedDiffShareHtml(report);
  assert.ok(!text.includes("/Users/"));
  assert.ok(!text.includes("user:pass"));
});

test("#1632 an https evidence reference without credentials stays in the report", () => {
  const input = copy(fixture<VerifiedDiffShareInput>("input.json"));
  const evidence = input.change.evidence.find((entry) => entry.id === "ev-asset")!;
  evidence.ref = "https://example.com/evidence/logo.json";
  const report = build(input as unknown as VerifiedDiffShareInput);
  const asset = report.changes.find((entry) => entry.path === "assets/logo.svg")!;
  assert.deepEqual(asset.evidence, [{ id: "ev-asset", ref: "https://example.com/evidence/logo.json", snapshot: evidence.snapshot }]);
  assert.match(verifiedDiffShareHtml(report), /href="https:\/\/example\.com\/evidence\/logo\.json"/u);
});

test("#1632 a moved section is reported as moved and the untouched heading stays in the unchanged list", () => {
  const input = singleFile("# First\n\none\n\n# Second\n\ntwo\n\n# Third\n\nthree\n", "# Second\n\ntwo\n\n# First\n\none\n\n# Third\n\nthree\n");
  const report = build(input);
  const page = report.changes[0]!;
  assert.ok(page.sections.some((section) => section.kind === "moved"), "the reordered section is a move, not a delete plus an add");
  assert.ok(page.sections.every((section) => section.kind !== "added" && section.kind !== "removed"));
  assert.ok(page.unchangedSections.includes("Third"));
  for (const section of page.sections) assert.ok(section.before !== undefined && section.after !== undefined);
});

test("#1632 an empty public selection renders the empty sections without naming withheld paths", () => {
  const input = copy(fixture<VerifiedDiffShareInput>("input.json"));
  input.public = [];
  input.links = [];
  const report = build(input as unknown as VerifiedDiffShareInput);
  assert.deepEqual(report.changes, []);
  assert.deepEqual(report.unchanged, []);
  assert.equal(report.withheld, Object.keys(input.change.target.files).length + 1);
  assert.equal(report.complete, true, "no public change makes no claim");
  const html = verifiedDiffShareHtml(report);
  assert.match(html, /No public path changed/u);
  assert.match(html, /No public path stayed unchanged/u);
  assert.match(html, /No receipt was cited/u);
  assert.match(html, /snapshot paths withheld/u);
});

test("#1632 a private source path and an absolute span are left out of the report", () => {
  const input = copy(fixture<VerifiedDiffShareInput>("input.json"));
  input.change.source.path = "docs/private/notes.md";
  input.change.source.span = { file: "/Users/armin/notes.md", line: 1, column: 1, endLine: 1, endColumn: 1 };
  const report = build(input as unknown as VerifiedDiffShareInput);
  assert.equal(report.source.path, undefined);
  const install = report.changes.find((entry) => entry.path === "docs/guide/install.md")!;
  assert.equal(install.source.span, undefined);
  assert.ok(!verifiedDiffShareJson(report).includes("/Users/"));
});

test("#1632 a content path outside the repository root is refused before it can reach public output", () => {
  const input = copy(fixture<VerifiedDiffShareInput>("input.json"));
  input.base["/absolute.md"] = "secret\n";
  const result = createVerifiedDiffShare(input as unknown as VerifiedDiffShareInput);
  assert.equal(result.report, undefined);
  assert.deepEqual(observed(result.problems), [{ path: "/base//absolute.md", code: "verified-diff-share.invalid-path" }]);
});

test("#1632 every refused variant carries its pinned code and pointer", () => {
  const expected = fixture<{ problems: Record<string, readonly { path: string; code: string }[]> }>("expected.json");
  const base = fixture<VerifiedDiffShareInput>("input.json") as unknown as MutableInput;
  const cases: [string, (input: MutableInput) => void][] = [
    ["version", (input) => { input.version = 2; }],
    ["unknownKey", (input) => { (input as unknown as Record<string, unknown>).extra = true; }],
    ["snapshot", (input) => { (input as unknown as Record<string, unknown>).base = []; }],
    ["type", (input) => { (input as unknown as Record<string, unknown>).links = {}; }],
    ["change", (input) => { (input as unknown as Record<string, unknown>).change = {}; }],
    ["snapshotHash", (input) => { input.base["docs/guide/install.md"] = "!\n" + input.base["docs/guide/install.md"]; }],
    ["missingContent", (input) => { delete input.base["docs/guide/install.md"]; }],
    ["unexpectedContent", (input) => { input.base["README.md"] = "extra\n"; }],
    ["invalidPath", (input) => { input.public = ["/absolute.md", ...input.public.slice(1)]; }],
    ["duplicatePath", (input) => { input.public = [input.public[0]!, input.public[0]!]; }],
    ["duplicateLink", (input) => { input.links = [input.links[0]!, input.links[0]!, ...input.links.slice(2)]; }],
    ["unknownPath", (input) => { input.public = ["docs/missing.md", ...input.public.slice(1)]; }],
    ["unknownEvidence", (input) => { input.links[0]!.evidence = ["ev-missing"]; }],
    ["unknownReceipt", (input) => { input.links[0]!.receipts = ["0".repeat(64)]; }],
    ["receipt", (input) => {
      input.links = input.links.map((link) => ({ ...link, receipts: [] }));
      input.receipts[0]!.checks[0]!.status = "made-up";
    }],
    ["duplicateReceipt", (input) => { input.receipts = [input.receipts[0]!, input.receipts[0]!]; }],
  ];
  for (const [name, mutate] of cases) {
    const input = copy(base as unknown as VerifiedDiffShareInput);
    mutate(input);
    const result = createVerifiedDiffShare(input as unknown as VerifiedDiffShareInput);
    assert.equal(result.report, undefined, `${name} is refused`);
    assert.deepEqual(observed(result.problems), expected.problems[name], `${name} gives its pointer and code`);
    for (const problem of result.problems) assert.ok(problem.message.length > 0, `${name} says what to write instead`);
  }
});
