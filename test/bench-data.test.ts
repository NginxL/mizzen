import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CASES, median } from "../scripts/bench-data.ts";
import type { BenchReport, BudgetFile, CaseName, Measurement } from "../scripts/bench-data.ts";

const script = fileURLToPath(new URL("../scripts/bench-data.ts", import.meta.url));

test("median picks the middle value and averages two", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test("the benchmark prints one measurement per record count and case, as JSON", () => {
  const run = spawnSync(process.execPath, ["--no-warnings", script, "--records", "30,60", "--runs", "1"], { encoding: "utf8", timeout: 240_000 });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.runs, 1);
  assert.equal(typeof report.node, "string");
  assert.equal(report.measurements.length, 8);
  assert.deepEqual(
    report.measurements.map((m: { records: number; case: string }) => [m.records, m.case]),
    [30, 60].flatMap((records) => CASES.map((name) => [records, name])),
  );
  const fields = ["cachedPages", "case", "cpuMs", "indexKb", "ms", "peakMb", "records", "renderedPages", "systemMs", "userMs"];
  for (const m of report.measurements) {
    const ran = m.case === "cold" || m.case === "one-record";
    assert.deepEqual(Object.keys(m).sort(), ran ? [...fields, "timings"].sort() : fields);
    assert.ok(m.ms > 0 && m.peakMb > 0);
    assert.ok(m.cpuMs > 0 && Math.abs(m.cpuMs - (m.userMs + m.systemMs)) <= 1, `${m.case} CPU time is user plus system`);
    if (!ran) continue;
    assert.deepEqual(Object.keys(m.timings).sort(), ["dataMs", "outputsMs", "renderMs", "writeMs"]);
    for (const ms of Object.values(m.timings)) assert.ok(Number.isFinite(ms) && (ms as number) >= 0, `${m.case} stage time`);
  }
  const one = report.measurements.find((m: { case: string; records: number }) => m.case === "one-record" && m.records === 60);
  assert.ok(one.renderedPages >= 1);
});

test("checkBudget pairs each measurement with its budget and flags the ones over", async () => {
  const { checkBudget, budgetTable } = await import("../scripts/bench-data.ts");
  const report = {
    node: "v0",
    platform: "x",
    arch: "y",
    runs: 1,
    measurements: [
      { records: 10, case: "cold", ms: 100, peakMb: 50, renderedPages: 1, cachedPages: 0, indexKb: 0 },
      { records: 10, case: "warm", ms: 5, peakMb: 50, renderedPages: 0, cachedPages: 0, indexKb: 0 },
      { records: 99, case: "cold", ms: 1, peakMb: 1, renderedPages: 0, cachedPages: 0, indexKb: 0 },
    ],
  } as const;
  const rows = checkBudget(report, { budgets: { "10": { cold: { ms: 90, peakMb: 60 }, warm: { ms: 10, peakMb: 60 } } } });
  assert.deepEqual(
    rows.map((r) => [r.case, r.metric, r.ok]),
    [["cold", "ms", false], ["cold", "peakMb", true], ["warm", "ms", true], ["warm", "peakMb", true]],
  );
  assert.match(budgetTable(rows), /\*\*over budget\*\*/);
});

test("a saved report is checked against its budget, and one measurement over it exits 1", () => {
  const parent = mkdtempSync(join(tmpdir(), "bench-budget-"));
  const budgetFile = join(parent, "budget.json");
  writeFileSync(budgetFile, JSON.stringify({ budgets: { "10": { cold: { ms: 90, peakMb: 60 } } } }));
  try {
    for (const [ms, peakMb, status] of [[120, 50, 1], [50, 80, 1], [50, 50, 0]] as const) {
      const file = join(parent, `report-${ms}-${peakMb}.json`);
      writeFileSync(
        file,
        JSON.stringify({
          node: "v0",
          platform: "x",
          arch: "y",
          runs: 1,
          measurements: [{ records: 10, case: "cold", ms, peakMb, renderedPages: 1, cachedPages: 0, indexKb: 0 }],
        }),
      );
      const run = spawnSync(process.execPath, ["--no-warnings", script, "--report", file, "--check", budgetFile], { encoding: "utf8" });
      assert.equal(run.status, status, `${ms} ms and ${peakMb} MB: ${run.stderr}`);
      assert.equal(run.stderr.includes("**over budget**"), status === 1, `${ms} ms and ${peakMb} MB name the over-budget row`);
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("the committed budget file covers every case of 1,000 and 10,000 records", async () => {
  const { readFileSync } = await import("node:fs");
  const file = JSON.parse(readFileSync(fileURLToPath(new URL("../bench/budget.json", import.meta.url)), "utf8"));
  for (const records of ["1000", "10000"]) {
    for (const name of CASES) {
      assert.ok(file.budgets[records][name].ms > 0 && file.budgets[records][name].peakMb > 0, `${records}/${name}`);
    }
  }
});

const slow = (report: BenchReport, factor: number): BenchReport => ({
  ...report,
  measurements: report.measurements.map((m) => ({ ...m, cpuMs: m.cpuMs === undefined ? undefined : Math.round(m.cpuMs * factor) })),
});

test("with a CPU budget the CPU time is gated and the wall time is information only", async () => {
  const { checkBudget, budgetTable } = await import("../scripts/bench-data.ts");
  const budgets = { budgets: { "10": { cold: { ms: 90, cpuMs: 100, peakMb: 60 } } } };
  const report = (ms: number, cpuMs: number | undefined): BenchReport => ({
    node: "v0",
    platform: "x",
    arch: "y",
    runs: 1,
    measurements: [{ records: 10, case: "cold", ms, cpuMs, peakMb: 50, renderedPages: 1, cachedPages: 0, indexKb: 0 }],
  });
  // A slow runner: wall time far over its number, CPU time under. It passes, and the wall row says it is information.
  const noisy = checkBudget(report(500, 80), budgets);
  assert.ok(noisy.every((r) => r.ok));
  assert.deepEqual(noisy.find((r) => r.metric === "ms")?.info, true);
  assert.match(budgetTable(noisy), /\| info \|/);
  // CPU time over its budget fails, whatever the wall time.
  const over = checkBudget(report(10, 101), budgets);
  assert.deepEqual(over.filter((r) => !r.ok).map((r) => r.metric), ["cpuMs"]);
  // A report from before CPU time was recorded is read, its memory is gated, and no wall number fails it.
  const old = checkBudget(report(500, undefined), budgets);
  assert.deepEqual(old.map((r) => [r.metric, r.ok]), [["ms", true], ["peakMb", true]]);
});

test("the last ten scheduled reports pass the committed budgets, and a 30% CPU slowdown over a budget fails", async () => {
  const { checkBudget } = await import("../scripts/bench-data.ts");
  const read = (path: string) => JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"));
  const budgets = read("../bench/budget.json") as BudgetFile;
  const history = read("../bench/history/data-benchmark.json") as { runs: { runId: number; measurements: Measurement[] }[] };
  const scheduled = history.runs.filter((run) => run.measurements.every((m) => m.cpuMs === undefined)).slice(-10);
  assert.equal(scheduled.length, 10);
  for (const run of scheduled) {
    const report: BenchReport = { node: "v0", platform: "x", arch: "y", runs: 3, measurements: run.measurements };
    const failing = checkBudget(report, budgets).filter((r) => !r.ok);
    assert.deepEqual(failing, [], `run ${run.runId} replays green`);
  }
  // A build that sits at its CPU budget passes; 30% more CPU time than the budget allows does not.
  const atBudget: BenchReport = {
    node: "v0",
    platform: "x",
    arch: "y",
    runs: 3,
    measurements: Object.entries(budgets.budgets).flatMap(([records, cases]) =>
      Object.entries(cases).map(([name, budget]) => ({
        records: Number(records),
        case: name as CaseName,
        ms: 1,
        cpuMs: budget.cpuMs,
        peakMb: 1,
        renderedPages: 0,
        cachedPages: 0,
        indexKb: 0,
      })),
    ),
  };
  assert.deepEqual(checkBudget(atBudget, budgets).filter((r) => !r.ok), []);
  const failing = checkBudget(slow(atBudget, 1.3), budgets).filter((r) => !r.ok);
  assert.ok(failing.length > 0 && failing.every((r) => r.metric === "cpuMs"));
});
