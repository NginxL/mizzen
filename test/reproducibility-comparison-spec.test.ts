/**
 * The Public Reproducibility Comparison contract, checked against the fixtures the implementation and the installed
 * case read. Two isolated builds agree on every locked input and output digest; one fixture changes a pinned content
 * input and its output, one keeps the inputs and changes the host time zone and its output, and the failure fixture
 * pins a missing second build, a malformed digest, an escaping path, a repeated public path, and a bad reference date.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { REPRODUCIBILITY_COMPARISON_VERSION } from "../src/contracts/version.ts";
import type { ReproducibilityBuild, ReproducibilityComparisonInput } from "../src/contracts/reproducibility.ts";
import { canonicalJson } from "../src/data/canonical.ts";
import { sha256 } from "../src/data/lock.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/reproducibility-challenge/", import.meta.url));

interface ExpectedCase {
  readonly id: string;
  readonly input: string;
  readonly report: boolean;
  readonly verdict?: "reproduced" | "diverged";
  readonly receipts?: readonly { readonly id: string; readonly receipt: string; readonly outputs: string }[];
  readonly first?: { readonly category: string; readonly path: string; readonly before?: string; readonly after?: string };
  readonly withheld?: number;
  readonly differences?: readonly { readonly category: string; readonly path: string; readonly before?: string; readonly after?: string }[];
  readonly hidden?: readonly string[];
  readonly codes: readonly string[];
  readonly paths: readonly string[];
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly ExpectedCase[];
};

const DIGEST = /^[0-9a-f]{64}$/;

/** Reads one checked-in input. */
function fixture(name: string): ReproducibilityComparisonInput {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as ReproducibilityComparisonInput;
}

/** A repository-relative path: no leading slash, no backslash, no empty, `.` or `..` segment. */
function relativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Every digest a build records. */
function digestsOf(build: ReproducibilityBuild): string[] {
  return [build.config.sha256, build.outputs.hash, ...Object.values(build.inputs.locks), ...Object.values(build.inputs.data), ...Object.values(build.inputs.content), ...Object.values(build.outputs.files)];
}

/** A build record the contract can compare, with the fields the fixtures exercise. */
function wellFormed(build: ReproducibilityBuild): boolean {
  return build.id !== "" && ["inputs", "config", "tools", "environment", "outputs"].every((key) => key in build);
}

test("#1659 the contract exports version 1", () => {
  assert.equal(REPRODUCIBILITY_COMPARISON_VERSION, 1);
  assert.equal(EXPECTED.version, 1);
});

for (const entry of EXPECTED.cases.filter((value) => value.report)) {
  test(`#1659 ${entry.id} is a self-consistent success fixture`, () => {
    const input = fixture(entry.input);
    assert.equal(input.version, 1);
    assert.equal(input.builds.length, 2, "exactly two isolated builds are compared");
    for (const build of input.builds) {
      assert.equal(wellFormed(build), true);
      for (const digest of digestsOf(build)) assert.match(digest, DIGEST);
      for (const path of [
        ...Object.keys(build.inputs.locks),
        ...Object.keys(build.inputs.data),
        ...Object.keys(build.inputs.content),
        ...Object.keys(build.outputs.files),
      ]) {
        assert.equal(relativePath(path), true, `${path} is repository-relative`);
      }
      if (build.config.referenceDate !== undefined) assert.match(build.config.referenceDate, /^\d{4}-\d{2}-\d{2}$/);
    }
    assert.equal(new Set(input.public).size, input.public.length);
    assert.equal(input.public.every(relativePath), true);

    const [a, b] = input.builds as [ReproducibilityBuild, ReproducibilityBuild];
    if (entry.verdict === "reproduced") assert.deepEqual(a.inputs, b.inputs, "both builds read the same locked inputs");
    assert.equal(a.config.sha256, b.config.sha256);
    assert.deepEqual(a.tools, b.tools);

    assert.deepEqual(
      input.builds.map((build) => ({ id: build.id, receipt: sha256(canonicalJson(build)), outputs: build.outputs.hash })),
      entry.receipts,
    );
    assert.equal(a.outputs.hash === b.outputs.hash, entry.verdict === "reproduced");

    if (entry.verdict === "diverged") {
      assert.notEqual(a.outputs.hash, b.outputs.hash, "a divergence always changes the recorded bytes");
    } else {
      assert.deepEqual(a.environment, b.environment);
      assert.deepEqual(entry.differences, []);
      assert.equal(entry.withheld, 0);
    }
  });
}

test("#1659 the changed pinned input is the first attributable difference", () => {
  const entry = EXPECTED.cases.find((value) => value.id === "diverged-input")!;
  const [a, b] = fixture(entry.input).builds as [ReproducibilityBuild, ReproducibilityBuild];
  assert.notEqual(a.inputs.content["index.md"], b.inputs.content["index.md"]);
  assert.deepEqual(a.inputs.locks, b.inputs.locks);
  assert.deepEqual(a.inputs.data, b.inputs.data);
  assert.deepEqual(entry.first, {
    category: "inputs",
    path: "content/index.md",
    before: a.inputs.content["index.md"],
    after: b.inputs.content["index.md"],
  });
  assert.equal(entry.differences?.[0]?.path, "content/index.md");
  assert.equal(entry.withheld, 1);
  const rendered = JSON.stringify(entry.differences);
  for (const path of entry.hidden ?? []) assert.equal(rendered.includes(path), false);
});

test("#1659 the environment fixture attributes a host difference to the environment", () => {
  const entry = EXPECTED.cases.find((value) => value.id === "diverged-environment")!;
  const [a, b] = fixture(entry.input).builds as [ReproducibilityBuild, ReproducibilityBuild];
  assert.notEqual(a.environment.timezone, b.environment.timezone);
  assert.equal(a.outputs.hash === b.outputs.hash, false, "different bytes are never reproduced");
  assert.deepEqual(entry.first, {
    category: "environment",
    path: "timezone",
    before: a.environment.timezone,
    after: b.environment.timezone,
  });
  assert.equal(entry.differences?.some((value) => value.category === "outputs"), true);
});

test("#1659 the invalid fixture exercises every refusal the contract names", () => {
  const entry = EXPECTED.cases.find((value) => value.id === "invalid-input")!;
  assert.equal(entry.report, false);
  const input = fixture(entry.input);
  const [build] = input.builds as [ReproducibilityBuild];
  assert.equal(input.builds.length, 1, "one build is not a pair");
  assert.equal(Object.values(build.outputs.files).some((digest) => !DIGEST.test(digest)), true);
  assert.equal(Object.keys(build.inputs.content).some((path) => !relativePath(path)), true);
  assert.equal(new Set(input.public).size < input.public.length, true);
  assert.equal(input.public.some((path) => !relativePath(path)), true);
  assert.doesNotMatch(build.config.referenceDate!, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(entry.codes, [
    "reproducibility-comparison.builds",
    "reproducibility-comparison.config",
    "reproducibility-comparison.path",
    "reproducibility-comparison.digest",
    "reproducibility-comparison.duplicate-public",
    "reproducibility-comparison.path",
  ]);
  assert.deepEqual(entry.paths, [
    "/builds",
    "/builds/0/config/referenceDate",
    "/builds/0/inputs/content/../escape.md",
    "/builds/0/outputs/files/index.html",
    "/public/1",
    "/public/2",
  ]);
});
