// acc-029-scale-reliability-10: the release check fails on a budget with no measurement and on a missing or over-budget scale corpus, not only on a number over its limit.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { missingMeasurements, type BenchReport, type BudgetFile } from "../../scripts/bench-data.ts";
import { SCALE_CORPORA } from "../../src/runtime/corpus.ts";

const script = fileURLToPath(new URL("../../scripts/bench-data.ts", import.meta.url));

const report: BenchReport = {
  node: "v24.0.0",
  platform: "linux",
  arch: "x64",
  runs: 1,
  measurements: [
    { records: 1000, case: "cold", ms: 10, peakMb: 10, renderedPages: 1, cachedPages: 0, indexKb: 0 },
  ],
};

const budgets: BudgetFile = {
  budgets: {
    "1000": {
      cold: { ms: 100, peakMb: 100 },
      warm: { ms: 100, peakMb: 100 },
    },
  },
};

test("a budgeted case with no measurement is named instead of skipped", () => {
  assert.deepEqual(missingMeasurements(report, budgets), [{ records: 1000, case: "warm" }]);
  assert.deepEqual(missingMeasurements({ ...report, measurements: [...report.measurements, { records: 1000, case: "warm", ms: 1, peakMb: 1, renderedPages: 1, cachedPages: 0, indexKb: 0 }] }, budgets), []);
});

test("the saved-report check exits 1 when a measurement is missing", () => {
  const folder = mkdtempSync(join(tmpdir(), "mizzen-scale-10-"));
  try {
    const reportPath = join(folder, "report.json");
    const budgetPath = join(folder, "budget.json");
    writeFileSync(reportPath, JSON.stringify(report));
    writeFileSync(budgetPath, JSON.stringify(budgets));

    const run = spawnSync(process.execPath, ["--no-warnings", script, "--report", reportPath, "--check", budgetPath], { encoding: "utf8" });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /Missing measurements: 1000\/warm/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the corpus gate exits 1 when a declared fixture has no measurement", () => {
  const folder = mkdtempSync(join(tmpdir(), "mizzen-scale-10-corpus-"));
  try {
    const reportPath = join(folder, "report.json");
    const corpusPath = join(folder, "corpus.json");
    writeFileSync(reportPath, JSON.stringify(report));
    const measured = SCALE_CORPORA.slice(0, -1).map((corpus) => ({
      id: corpus.id,
      dimensions: corpus.dimensions,
      cpuMs: corpus.budget.cpuMs,
      memoryMb: corpus.budget.memoryMb,
    }));
    writeFileSync(corpusPath, JSON.stringify(measured));

    const run = spawnSync(process.execPath, ["--no-warnings", script, "--report", reportPath, "--corpus", corpusPath], { encoding: "utf8" });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /scale-large/);
    assert.match(run.stderr, /No measurement for corpus/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
