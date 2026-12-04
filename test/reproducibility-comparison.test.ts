/**
 * The Public Reproducibility Comparison builder. Two real isolated builds of one site are compared as reproduced;
 * changing one pinned input gives an attributed divergence in `inputs`; a host time-zone difference that changes the
 * bytes is attributed to `environment`; an environment-only difference stays `reproduced`; a private differing path is
 * withheld; reversed builds give the same bytes; and every malformed shape is refused with its code.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ReproducibilityBuild, ReproducibilityComparisonInput } from "../src/contracts/reproducibility.ts";
import { createReproducibilityComparison, compareReproducibilityBuilds, reproducibilityBuildOf, reproducibilityComparisonHtml, reproducibilityComparisonJson } from "../src/reproduce/comparison.ts";
import { build } from "../src/pipeline/build.ts";
import { buildReportOf } from "../src/reproduce/manifest.ts";

const THEME = fileURLToPath(new URL("../../lateen", import.meta.url));
const DIR = fileURLToPath(new URL("./fixtures/verified-change/reproducibility-challenge", import.meta.url));
const CONFIG = "title: Demo\nurl: https://example.com\ndefaults:\n  - path: \"\"\n    values:\n      layout: doc\n";

/** Reads one checked-in input. */
function fixture(name: string): ReproducibilityComparisonInput {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as ReproducibilityComparisonInput;
}

/** A copy a test may change. */
function clone(name: string): ReproducibilityComparisonInput {
  return JSON.parse(JSON.stringify(fixture(name))) as ReproducibilityComparisonInput;
}

/** Writes a one-page site and returns its root. */
function site(parent: string, text: string): string {
  const root = join(parent, "site");
  mkdirSync(join(root, "content"), { recursive: true });
  writeFileSync(join(root, "mizzen.yaml"), CONFIG);
  writeFileSync(join(root, "content", "index.md"), `---\ntitle: Home\n---\n\n${text}\n`);
  return root;
}

/** Builds the site into `out` and returns its public record. */
async function buildOnce(root: string, out: string, id: string): Promise<ReproducibilityBuild> {
  const result = await build({ root, out, themeRoot: THEME, defaultLayout: "doc" });
  assert.deepEqual(result.diagnostics.filter((finding) => finding.severity === "error"), []);
  return reproducibilityBuildOf(await buildReportOf({ root, out, themeRoot: THEME }), id);
}

test("#1662 two real isolated builds of one site are reproduced byte for byte", async () => {
  const parent = mkdtempSync(join(tmpdir(), "reproducibility-"));
  const root = site(parent, "Home");
  try {
    const a = await buildOnce(root, join(parent, "out-a"), "clean-a");
    const b = await buildOnce(root, join(parent, "out-b"), "clean-b");
    const result = createReproducibilityComparison({ version: 1, builds: [b, a], public: Object.keys(a.outputs.files) });
    assert.deepEqual(result.problems, []);
    assert.equal(result.report?.verdict, "reproduced");
    assert.deepEqual(result.report?.differences, []);
    assert.equal(result.report?.withheld, 0);
    assert.equal(result.report?.first, undefined);
    assert.deepEqual(result.report?.builds.map((entry) => entry.id), ["clean-a", "clean-b"]);
    assert.equal(result.report?.builds[0]?.outputs, a.outputs.hash);
    assert.notEqual(result.report?.builds[0]?.receipt, result.report?.builds[1]?.receipt);
    assert.equal(reproducibilityComparisonJson(result.report!), reproducibilityComparisonJson(createReproducibilityComparison({ version: 1, builds: [a, b], public: Object.keys(a.outputs.files) }).report!));
    assert.match(reproducibilityComparisonHtml(result.report!), /Reproduced/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("#1662 changing a pinned input makes the divergence visible and attributable", async () => {
  const parent = mkdtempSync(join(tmpdir(), "reproducibility-"));
  const root = site(parent, "Home");
  try {
    const a = await buildOnce(root, join(parent, "out-a"), "clean-a");
    writeFileSync(join(root, "content", "index.md"), "---\ntitle: Home\n---\n\nChanged\n");
    const b = await buildOnce(root, join(parent, "out-b"), "clean-b");
    assert.notEqual(a.inputs.content["content/index.md"], b.inputs.content["content/index.md"]);
    assert.notEqual(a.outputs.hash, b.outputs.hash);
    const result = createReproducibilityComparison({ version: 1, builds: [a, b], public: ["content/index.md", "index.html"] });
    assert.deepEqual(result.problems, []);
    assert.equal(result.report?.verdict, "diverged");
    assert.deepEqual(result.report?.first, {
      category: "inputs",
      path: "content/index.md",
      before: a.inputs.content["content/index.md"],
      after: b.inputs.content["content/index.md"],
    });
    assert.equal(result.report?.differences.some((difference) => difference.category === "outputs"), true);
    assert.match(result.report!.reason, /inputs at content\/index\.md/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("#1662 the checked-in diverged fixture attributes the changed input first", () => {
  const result = createReproducibilityComparison(fixture("input-diverged.json"));
  assert.deepEqual(result.problems, []);
  const expected = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as { cases: readonly { id: string; first?: unknown; withheld?: number }[] };
  const pinned = expected.cases.find((entry) => entry.id === "diverged-input")!;
  assert.deepEqual(result.report?.first, pinned.first);
  assert.equal(result.report?.withheld, pinned.withheld);
  assert.equal(result.report?.differences.length, 3);
  const json = reproducibilityComparisonJson(result.report!);
  const html = reproducibilityComparisonHtml(result.report!);
  for (const secret of ["private/plan/index.html", "output-private-diverged"]) {
    assert.equal(json.includes(secret), false);
    assert.equal(html.includes(secret), false);
  }
  assert.match(html, /1 differing path withheld/);
  assert.match(html, /First difference: inputs/);
});

test("#1662 a host time zone that changes the bytes is attributed to the environment", () => {
  const result = createReproducibilityComparison(fixture("input-environment.json"));
  assert.equal(result.report?.verdict, "diverged");
  assert.deepEqual(result.report?.first, { category: "environment", path: "timezone", before: "UTC", after: "America/New_York" });
  assert.equal(result.report?.differences[0]?.category, "environment");
  assert.match(reproducibilityComparisonHtml(result.report!), /environment at/);
});

test("#1662 an environment-only difference stays reproduced and visible", () => {
  const input = clone("input.json");
  const b = input.builds[1] as { environment: { timezone: string } };
  b.environment.timezone = "America/New_York";
  const result = createReproducibilityComparison(input);
  assert.equal(result.report?.verdict, "reproduced");
  assert.deepEqual(result.report?.differences, [{ category: "environment", path: "timezone", before: "UTC", after: "America/New_York" }]);
  assert.deepEqual(result.report?.first, { category: "environment", path: "timezone", before: "UTC", after: "America/New_York" });
  assert.match(result.report!.reason, /only their environment differs/);
});

test("#1662 a divergence with only private paths public stays attributed to withholding", () => {
  const input = clone("input.json");
  const b = input.builds[1] as { outputs: { files: Record<string, string> } };
  b.outputs.files["private/plan/index.html"] = "9dfaeaf0d940a2bb2165388ac92139677071b5270182af6feadc06942e914dcd";
  const result = createReproducibilityComparison(input);
  assert.equal(result.report?.verdict, "diverged");
  assert.equal(result.report?.first, undefined);
  assert.deepEqual(result.report?.differences, []);
  assert.equal(result.report?.withheld, 1);
  assert.match(result.report!.reason, /every differing path is withheld/);
  assert.match(reproducibilityComparisonHtml(result.report!), /No public difference/);
});

test("#1662 an added output is named with one side only", () => {
  const input = clone("input.json");
  const b = input.builds[1] as { outputs: { files: Record<string, string> } };
  b.outputs.files["assets/extra.css"] = "097539e15b736fd24568622d4d5e3460d5261766b4eda30567868e63ef1c0f77";
  const result = createReproducibilityComparison({ ...input, public: [...input.public, "assets/extra.css"] });
  assert.deepEqual(result.report?.differences, [{ category: "outputs", path: "assets/extra.css", after: "097539e15b736fd24568622d4d5e3460d5261766b4eda30567868e63ef1c0f77" }]);
  assert.match(reproducibilityComparisonHtml(result.report!), /\(absent\)/);
});

test("#1662 reversed builds give the same report", () => {
  const input = fixture("input-diverged.json");
  const forward = createReproducibilityComparison(input).report!;
  const reverse = createReproducibilityComparison({ ...input, builds: [input.builds[1]!, input.builds[0]!] }).report!;
  assert.equal(reproducibilityComparisonJson(forward), reproducibilityComparisonJson(reverse));
  assert.equal(forward.id, reverse.id);
  assert.deepEqual(forward.first, reverse.first);
});

test("#1662 compareReproducibilityBuilds names every category", () => {
  const input = clone("input.json");
  const [a, b] = input.builds as [ReproducibilityBuild, ReproducibilityBuild];
  const { lang: _removed, ...environment } = b.environment;
  const changed = {
    ...b,
    inputs: { locks: { ...b.inputs.locks, "urls.lock.json": "0c030586945fe504b604ecc2e875c38ede400cd5cd73da9730302162e6b02c6f" }, data: {}, content: b.inputs.content },
    config: { sha256: "4868da4fd3b048e07ae1b6c1729e60e7f5b72fd87cfb5f638024e9618915208c" },
    tools: { ...b.tools, node: "24.1.0" },
    environment: { ...environment, locale: "de-DE", sourceDateEpoch: "1700000000" },
    outputs: { hash: b.outputs.hash, files: { ...b.outputs.files, "assets/extra.css": "097539e15b736fd24568622d4d5e3460d5261766b4eda30567868e63ef1c0f77" } },
  } satisfies ReproducibilityBuild;
  const paths = compareReproducibilityBuilds(a, changed).map((difference) => `${difference.category}:${difference.path}`);
  assert.deepEqual(paths, [
    "inputs:data/authors.json",
    "inputs:urls.lock.json",
    "config:referenceDate",
    "config:sha256",
    "tools:node",
    "environment:lang",
    "environment:locale",
    "environment:sourceDateEpoch",
    "outputs:assets/extra.css",
  ]);
});

test("#1662 the checked-in reproduced comparison is byte-identical", () => {
  const result = createReproducibilityComparison(fixture("input.json"));
  assert.deepEqual(result.problems, []);
  assert.equal(reproducibilityComparisonJson(result.report!), readFileSync(join(DIR, "comparison.json"), "utf8"));
  assert.equal(reproducibilityComparisonHtml(result.report!), readFileSync(join(DIR, "comparison.html"), "utf8"));
});

test("#1662 the invalid fixture gives its positioned diagnostics", () => {
  const result = createReproducibilityComparison(fixture("input-invalid.json"));
  assert.equal(result.report, undefined);
  assert.deepEqual(result.problems.map((entry) => entry.code), [
    "reproducibility-comparison.builds",
    "reproducibility-comparison.config",
    "reproducibility-comparison.path",
    "reproducibility-comparison.digest",
    "reproducibility-comparison.duplicate-public",
    "reproducibility-comparison.path",
  ]);
  assert.deepEqual(result.problems.map((entry) => entry.path), [
    "/builds",
    "/builds/0/config/referenceDate",
    "/builds/0/inputs/content/../escape.md",
    "/builds/0/outputs/files/index.html",
    "/public/1",
    "/public/2",
  ]);
});

test("#1662 every malformed shape is refused before a report exists", () => {
  const input = clone("input.json");
  const [a] = input.builds as [ReproducibilityBuild];
  const cases: readonly { readonly value: unknown; readonly code: string }[] = [
    { value: null, code: "reproducibility-comparison.version" },
    { value: { ...input, version: 2 }, code: "reproducibility-comparison.version" },
    { value: { ...input, extra: true }, code: "reproducibility-comparison.unknown-key" },
    { value: { ...input, builds: "two" }, code: "reproducibility-comparison.type" },
    { value: { ...input, public: "all" }, code: "reproducibility-comparison.type" },
    { value: { ...input, builds: [a, 7] }, code: "reproducibility-comparison.build" },
    { value: { ...input, builds: [{ ...a, id: "" }, a] }, code: "reproducibility-comparison.build" },
    { value: { ...input, builds: [{ ...a, inputs: {} }, a] }, code: "reproducibility-comparison.build" },
    { value: { ...input, builds: [{ ...a, inputs: { ...a.inputs, data: { "/abs": a.config.sha256 } } }, a] }, code: "reproducibility-comparison.path" },
    { value: { ...input, builds: [{ ...a, inputs: { ...a.inputs, data: { "a.json": "short" } } }, a] }, code: "reproducibility-comparison.digest" },
    { value: { ...input, builds: [{ ...a, config: {} }, a] }, code: "reproducibility-comparison.digest" },
    { value: { ...input, builds: [{ ...a, tools: { mizzen: "1", node: "24", theme: 1 } }, a] }, code: "reproducibility-comparison.build" },
    { value: { ...input, builds: [{ ...a, environment: { timezone: "", locale: "en-US" } }, a] }, code: "reproducibility-comparison.environment" },
    { value: { ...input, builds: [{ ...a, environment: { timezone: "UTC", locale: "en-US", lang: 1 } }, a] }, code: "reproducibility-comparison.environment" },
    { value: { ...input, builds: [{ ...a, outputs: { hash: "short", files: {} } }, a] }, code: "reproducibility-comparison.digest" },
    { value: { ...input, builds: [{ ...a, outputs: { hash: a.outputs.hash, files: [] } }, a] }, code: "reproducibility-comparison.build" },
    { value: { ...input, builds: [{ ...a, outputs: { hash: a.outputs.hash, files: { "../x": a.outputs.hash } } }, a] }, code: "reproducibility-comparison.path" },
    { value: { ...input, builds: [{ ...a, outputs: { hash: a.outputs.hash, files: { "x.html": "short" } } }, a] }, code: "reproducibility-comparison.digest" },
    { value: { ...input, builds: [a, { ...a }] }, code: "reproducibility-comparison.builds" },
    { value: { ...input, public: ["index.html", "/abs"] }, code: "reproducibility-comparison.path" },
  ];
  for (const entry of cases) {
    const result = createReproducibilityComparison(entry.value as ReproducibilityComparisonInput);
    assert.equal(result.report, undefined, `${entry.code} produces no report`);
    assert.equal(result.problems.some((problem) => problem.code === entry.code), true, `${entry.code} is reported`);
  }
});

test("#1662 reproducibilityBuildOf keeps the recorded values and an absent reference date", () => {
  const input = clone("input.json");
  const buildInput = input.builds[0]!;
  const report = {
    format: 1,
    categories: ["inputs", "config", "tools", "environment", "outputs"],
    inputs: { locks: buildInput.inputs.locks, data: buildInput.inputs.data, content: buildInput.inputs.content },
    config: { sha256: buildInput.config.sha256, referenceDate: "2026-01-01", rules: {} },
    tools: buildInput.tools,
    environment: buildInput.environment,
    outputs: buildInput.outputs,
  } as unknown as Parameters<typeof reproducibilityBuildOf>[0];
  assert.deepEqual({ ...reproducibilityBuildOf(report, buildInput.id) }, buildInput);
  const withoutDate = { ...report, config: { sha256: buildInput.config.sha256, rules: {} } } as unknown as Parameters<typeof reproducibilityBuildOf>[0];
  assert.equal("referenceDate" in reproducibilityBuildOf(withoutDate, "from-report").config, false);
});
