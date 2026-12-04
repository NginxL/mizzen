// acc-030-stability-contract: the package is compiled into a temporary folder, then a clean project outside the
// repository migrates the version-0 fixture and checks the compatible, breaking, announced, and early candidates.
// Every required failure comes from the installed artifact, and the same input gives the same report twice.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as StabilityModule from "../../src/stability/index.ts";
import type * as Contracts from "../../src/contracts/index.ts";
import type { StabilityReport, StabilitySnapshot } from "../../src/contracts/stability.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/stability-contract/", import.meta.url));

let installed: string;
let stability: typeof StabilityModule;
let contracts: typeof Contracts;

/** Reads one checked-in fixture. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as T;
}

/** The migrated version-1 baseline from the checked-in version-0 fixture. */
function baseline(): StabilitySnapshot {
  const migrated = stability.migrateStabilitySnapshot(fixture("previous-0.2.8.json"));
  assert.deepEqual(migrated.problems, []);
  assert.ok(migrated.snapshot !== undefined);
  return migrated.snapshot;
}

/** Parses one checked-in version-1 fixture. */
function snapshot(name: string): StabilitySnapshot {
  const parsed = stability.parseStabilitySnapshot(fixture(name));
  assert.deepEqual(parsed.problems, [], `${name} parses`);
  assert.ok(parsed.snapshot !== undefined);
  return parsed.snapshot;
}

before(async () => {
  installed = mkdtempSync(join(tmpdir(), "stability-contract-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(installed, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(installed, "package.json"), '{"type":"module"}\n');
  stability = (await import(pathToFileURL(join(installed, "dist", "stability", "index.js")).href)) as typeof StabilityModule;
  contracts = (await import(pathToFileURL(join(installed, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => rmSync(installed, { recursive: true, force: true }));

test("#1627 the installed package exposes the stability contract version", () => {
  assert.equal(contracts.STABILITY_CONTRACT_VERSION, 1);
});

test("#1627 the installed package migrates the version-0 fixture to the checked-in snapshot", () => {
  const migrated = stability.migrateStabilitySnapshot(fixture("previous-0.2.8.json"));
  assert.equal(migrated.version, 1);
  assert.deepEqual(migrated.snapshot, fixture<StabilitySnapshot>("migrated-0.2.8.json"));
  assert.deepEqual(stability.migrateStabilitySnapshot(migrated.snapshot), migrated, "migration is idempotent");
});

test("#1627 the installed package returns the checked-in compatible report twice", () => {
  const candidate = snapshot("candidate-0.3.0.json");
  const report = stability.checkStabilityCompatibility(baseline(), candidate);
  assert.deepEqual(report, fixture<StabilityReport>("expected-compatible.json"));
  assert.deepEqual(stability.checkStabilityCompatibility(baseline(), candidate), report);
  assert.equal(readFileSync(join(FIXTURE, "candidate-0.3.0.json"), "utf8").endsWith("\n"), true, "the run writes nothing");
});

test("#1627 the installed package fails a candidate that removes an active entry", () => {
  const report = stability.checkStabilityCompatibility(baseline(), snapshot("candidate-breaking.json"));
  assert.equal(report.passed, false);
  assert.deepEqual(report.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/entries/1", code: "stability.unannounced-breaking" },
  ]);
});

test("#1627 the installed package allows the announced removal and fails the early one", () => {
  const deprecated = snapshot("baseline-deprecated.json");
  const announced = stability.checkStabilityCompatibility(deprecated, snapshot("candidate-announced.json"));
  assert.equal(announced.passed, true);
  assert.deepEqual(announced.changes, [
    {
      surface: "sdk",
      id: "legacyReadKnowledge",
      change: "removed",
      breaking: true,
      announced: true,
      path: "/entries/0",
      replacement: "readKnowledgeSnapshot",
    },
  ]);
  const early = stability.checkStabilityCompatibility(deprecated, snapshot("candidate-early.json"));
  assert.equal(early.passed, false);
  assert.deepEqual(early.problems.map(({ path, code }) => ({ path, code })), [
    { path: "/entries/0", code: "stability.early-removal" },
  ]);
});
