// #1624 the stability reader, version-0 migration, and compatibility check run offline and deterministically. Every
// branch that can refuse a document or fail a candidate has a case here, and the checked-in fixtures pin the report.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { StabilityEntry, StabilityReport, StabilitySnapshot } from "../src/contracts/stability.ts";
import { STABILITY_CONTRACT_VERSION } from "../src/contracts/version.ts";
import { checkStabilityCompatibility, migrateStabilitySnapshot, parseStabilitySnapshot } from "../src/stability/index.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/stability-contract/", import.meta.url));

/** Reads one checked-in fixture. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** Reads a fixture that must parse. */
function snapshot(name: string): StabilitySnapshot {
  const result = parseStabilitySnapshot(fixture(name));
  assert.deepEqual(result.problems, [], `${name} parses`);
  assert.ok(result.snapshot !== undefined);
  return result.snapshot;
}

/** A minimal version-1 snapshot. */
function withEntries(packageVersion: string, entries: readonly StabilityEntry[]): StabilitySnapshot {
  return { version: 1, package: packageVersion, entries };
}

/** The code at one pointer. */
function codeAt(report: { readonly problems: readonly { readonly path: string; readonly code: string }[] }, path: string): string | undefined {
  return report.problems.find((entry) => entry.path === path)?.code;
}

test("#1624 the stability contract speaks version 1", () => {
  assert.equal(STABILITY_CONTRACT_VERSION, 1);
});

test("#1624 a version-1 snapshot parses with its entries in input order", () => {
  const parsed = snapshot("migrated-0.2.8.json");
  assert.equal(parsed.version, 1);
  assert.equal(parsed.package, "0.2.8");
  assert.deepEqual(parsed.entries.map((entry) => `${entry.surface}:${entry.id}`), [
    "cli:conformance",
    "cli:doctor",
    "schema:change-envelope",
    "schema:knowledge-bundle",
    "sdk:diffKnowledgeSnapshots",
    "sdk:legacyReadKnowledge",
    "sdk:readKnowledgeSnapshot",
  ]);
  assert.deepEqual(parseStabilitySnapshot(fixture("baseline-deprecated.json")).snapshot, fixture("baseline-deprecated.json"));
});

test("#1624 an invalid snapshot returns a positioned problem and no snapshot", () => {
  const cases: readonly (readonly [string, unknown, string, string])[] = [
    ["not an object", null, "", "stability.invalid-snapshot"],
    ["another version", { version: 2, package: "0.3.0", entries: [] }, "/version", "stability.version"],
    ["bad package", { version: 1, package: "0.3", entries: [] }, "/package", "stability.invalid-snapshot"],
    ["entries not an array", { version: 1, package: "0.3.0", entries: {} }, "/entries", "stability.invalid-snapshot"],
    ["entry not an object", { version: 1, package: "0.3.0", entries: [null] }, "/entries/0", "stability.invalid-snapshot"],
    ["unknown surface", { version: 1, package: "0.3.0", entries: [{ surface: "http", id: "x", state: "active" }] }, "/entries/0/surface", "stability.surface"],
    ["empty id", { version: 1, package: "0.3.0", entries: [{ surface: "cli", id: "", state: "active" }] }, "/entries/0/id", "stability.invalid-snapshot"],
    ["unknown state", { version: 1, package: "0.3.0", entries: [{ surface: "cli", id: "x", state: "removed" }] }, "/entries/0/state", "stability.state"],
    ["empty replacement", { version: 1, package: "0.3.0", entries: [{ surface: "cli", id: "x", state: "deprecated", replacement: "" }] }, "/entries/0/replacement", "stability.invalid-snapshot"],
    ["bad removeIn", { version: 1, package: "0.3.0", entries: [{ surface: "cli", id: "x", state: "deprecated", removeIn: "next" }] }, "/entries/0/removeIn", "stability.invalid-snapshot"],
    [
      "duplicate identity",
      { version: 1, package: "0.3.0", entries: [{ surface: "cli", id: "x", state: "active" }, { surface: "cli", id: "x", state: "deprecated" }] },
      "/entries/1",
      "stability.duplicate-entry",
    ],
  ];
  for (const [name, value, path, code] of cases) {
    const result = parseStabilitySnapshot(value);
    assert.equal(result.snapshot, undefined, name);
    assert.deepEqual(result.problems.map((entry) => [entry.path, entry.code]), [[path, code]], name);
  }
});

test("#1624 the version-0 fixture migrates to the checked-in version-1 snapshot in the same order", () => {
  const result = migrateStabilitySnapshot(fixture("previous-0.2.8.json"));
  assert.equal(result.version, 1);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.snapshot, fixture("migrated-0.2.8.json"));
  assert.deepEqual(migrateStabilitySnapshot(result.snapshot), { version: 1, snapshot: fixture("migrated-0.2.8.json"), problems: [] });
});

test("#1624 an unmigratable document returns a positioned problem and no snapshot", () => {
  const cases: readonly (readonly [string, unknown, string, string])[] = [
    ["not an object", null, "", "stability.invalid-snapshot"],
    ["another version", { version: 2, package: "0.2.8", surface: [] }, "/version", "stability.version"],
    ["bad package", { version: 0, package: "0.2", surface: [] }, "/package", "stability.invalid-snapshot"],
    ["surface not an array", { version: 0, package: "0.2.8", surface: {} }, "/surface", "stability.invalid-migration"],
    ["surface item not a string", { version: 0, package: "0.2.8", surface: [1] }, "/surface/0", "stability.invalid-migration"],
    ["no colon", { version: 0, package: "0.2.8", surface: ["conformance"] }, "/surface/0", "stability.invalid-migration"],
    ["unknown surface", { version: 0, package: "0.2.8", surface: ["http:x"] }, "/surface/0", "stability.invalid-migration"],
    ["empty id", { version: 0, package: "0.2.8", surface: ["cli:"] }, "/surface/0", "stability.invalid-migration"],
    ["duplicate identity", { version: 0, package: "0.2.8", surface: ["cli:x", "cli:x"] }, "/surface/1", "stability.duplicate-entry"],
  ];
  for (const [name, value, path, code] of cases) {
    const result = migrateStabilitySnapshot(value);
    assert.equal(result.snapshot, undefined, name);
    assert.deepEqual(result.problems.map((entry) => [entry.path, entry.code]), [[path, code]], name);
  }
});

test("#1624 the compatible candidate gives exactly the checked-in report twice", () => {
  const baseline = migrateStabilitySnapshot(fixture("previous-0.2.8.json")).snapshot!;
  const report = checkStabilityCompatibility(baseline, snapshot("candidate-0.3.0.json"));
  assert.deepEqual(report, fixture<StabilityReport>("expected-compatible.json"));
  assert.deepEqual(checkStabilityCompatibility(baseline, snapshot("candidate-0.3.0.json")), report);
  assert.deepEqual(report.changes.map((change) => [change.surface, change.id, change.change]), [
    ["sdk", "legacyReadKnowledge", "deprecated"],
    ["sdk", "verifyKnowledgeSnapshot", "added"],
  ]);
});

test("#1624 removing an active entry fails as unannounced", () => {
  const baseline = migrateStabilitySnapshot(fixture("previous-0.2.8.json")).snapshot!;
  const report = checkStabilityCompatibility(baseline, snapshot("candidate-breaking.json"));
  assert.equal(report.passed, false);
  assert.deepEqual(report.problems.map((entry) => [entry.path, entry.code]), [["/entries/1", "stability.unannounced-breaking"]]);
  assert.deepEqual(report.changes, [
    { surface: "cli", id: "doctor", change: "removed", breaking: true, announced: false, path: "/entries/1" },
  ]);
});

test("#1624 a deprecation, an addition, and the report order are stable", () => {
  const baseline = withEntries("0.2.8", [
    { surface: "sdk", id: "zebra", state: "active" },
    { surface: "cli", id: "zebra", state: "active" },
    { surface: "cli", id: "apple", state: "active" },
  ]);
  const candidate = withEntries("0.3.0", [
    { surface: "sdk", id: "zebra", state: "active" },
    { surface: "cli", id: "zebra", state: "deprecated", replacement: "sdk:zebra", removeIn: "0.4.0" },
    { surface: "cli", id: "apple", state: "active" },
    { surface: "cli", id: "beta", state: "active" },
  ]);
  const report = checkStabilityCompatibility(baseline, candidate);
  assert.equal(report.passed, true);
  assert.deepEqual(report.changes.map((change) => [change.surface, change.id, change.change, change.path]), [
    ["cli", "beta", "added", "/entries/3"],
    ["cli", "zebra", "deprecated", "/entries/1"],
  ]);
});

test("#1624 a deprecated entry that stays put is unchanged and passes", () => {
  const baseline = withEntries("0.2.8", [{ surface: "sdk", id: "legacy", state: "deprecated", replacement: "next", removeIn: "0.3.0" }]);
  const report = checkStabilityCompatibility(baseline, withEntries("0.3.0", baseline.entries));
  assert.equal(report.passed, true);
  assert.deepEqual(report.changes, []);
});

test("#1624 a deprecated removal passes only at or after removeIn", () => {
  const baseline = snapshot("baseline-deprecated.json");
  const announced = checkStabilityCompatibility(baseline, snapshot("candidate-announced.json"));
  assert.equal(announced.passed, true);
  assert.deepEqual(announced.changes, [
    { surface: "sdk", id: "legacyReadKnowledge", change: "removed", breaking: true, announced: true, path: "/entries/0", replacement: "readKnowledgeSnapshot" },
  ]);
  const early = checkStabilityCompatibility(baseline, snapshot("candidate-early.json"));
  assert.equal(early.passed, false);
  assert.deepEqual(early.problems.map((entry) => [entry.path, entry.code]), [["/entries/0", "stability.early-removal"]]);
});

test("#1624 a deprecated removal needs a replacement and a removal version", () => {
  const noReplacement = withEntries("0.2.8", [{ surface: "sdk", id: "legacy", state: "deprecated", removeIn: "0.3.0" }]);
  const removed = withEntries("0.3.0", []);
  assert.equal(codeAt(checkStabilityCompatibility(noReplacement, removed), "/entries/0"), "stability.missing-replacement");

  const noVersion = withEntries("0.2.8", [{ surface: "sdk", id: "legacy", state: "deprecated", replacement: "next" }]);
  assert.equal(codeAt(checkStabilityCompatibility(noVersion, removed), "/entries/0"), "stability.early-removal");
});

test("#1624 the removal version compares numeric major, minor, and patch", () => {
  const removed = withEntries("0.3.0", []);
  const baselineWith = (removeIn: string) => withEntries("0.2.8", [{ surface: "sdk", id: "legacy", state: "deprecated", replacement: "next", removeIn }]);
  assert.equal(checkStabilityCompatibility(baselineWith("0.3.0"), removed).passed, true, "equal");
  assert.equal(checkStabilityCompatibility(baselineWith("0.2.9"), removed).passed, true, "minor");
  assert.equal(checkStabilityCompatibility(baselineWith("0.3.1"), removed).passed, false, "patch not reached");
  assert.equal(checkStabilityCompatibility(baselineWith("1.0.0"), withEntries("0.9.9", [])).passed, false, "major not reached");
});
