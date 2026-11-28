// acc-benchmark: the benchmark's results are published from data, and the release ref runs the benchmark job.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { BenchReport, BudgetFile } from "../scripts/bench-data.ts";
import { append, entry } from "../scripts/bench-history.ts";
import type { History } from "../scripts/bench-history.ts";
import { runsSection, sitePage } from "../scripts/perf-doc.ts";

const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

const report: BenchReport = {
  node: "v24.1.0",
  platform: "linux",
  arch: "x64",
  cpu: "Runner CPU",
  theme: "0.2.5",
  runs: 3,
  measurements: [
    { records: 10000, case: "cold", ms: 90000, cpuMs: 80000, userMs: 70000, systemMs: 10000, peakMb: 4000, renderedPages: 10101, cachedPages: 0, indexKb: 0 },
    { records: 10000, case: "one-record", ms: 30000, cpuMs: 28000, peakMb: 4000, renderedPages: 1, cachedPages: 10100, indexKb: 0 },
  ],
};
const budgets: BudgetFile = { budgets: { "10000": { cold: { ms: 140000, cpuMs: 160000, peakMb: 8000 }, "one-record": { ms: 100000, peakMb: 8000 } } } };
const meta = (runId: number, date: string) => ({ runId, url: `https://github.com/velella-sh/mizzen/actions/runs/${runId}`, date, commit: "a".repeat(40), conclusion: "success" });

test("a run is added once, in run order, and keeps only the numbers a reader compares", () => {
  const empty: History = { note: "n", runs: [] };
  const second = entry(meta(2, "2026-01-02"), report);
  const once = append(append(empty, second), entry(meta(1, "2026-01-01"), report));
  assert.deepEqual(once.runs.map((r) => r.runId), [1, 2]);
  assert.equal(append(once, second), once, "a run already in the history is left alone");
  assert.equal(second.theme, "0.2.5");
  assert.equal(second.runner, "Runner CPU");
  assert.equal(second.measurements[0]?.cpuMs, 80000);
  assert.equal("userMs" in (second.measurements[0] ?? {}), false);
});

test("the page shows the latest run per case with its budget, runner, theme and link, and every scheduled run", () => {
  const history = append(append({ note: "n", runs: [] }, entry(meta(1, "2026-01-01"), report)), entry(meta(2, "2026-01-02"), report));
  const text = runsSection(history, budgets);
  assert.match(text, /\[2026-01-02\]\(https:\/\/github\.com\/velella-sh\/mizzen\/actions\/runs\/2\), success, on Runner CPU, Node 24\.1\.0, Lateen 0\.2\.5, commit `aaaaaaa`/);
  assert.match(text, /\| 10,000 \| cold build, no cache \| 90\.0 s \| 80\.0 s \| 160\.0 s CPU \| 4,000 MB \| 8,000 MB \|/);
  assert.match(text, /\| 10,000 \| one record edited \| 30\.0 s \| 28\.0 s \| 100\.0 s wall \|/);
  assert.ok(text.indexOf("runs/2)") < text.lastIndexOf("runs/1)"), "newest first");
  assert.equal(runsSection({ note: "n", runs: [] }, budgets), "");
  assert.ok(sitePage(report, budgets, history).includes(text));
});

test("the committed history is data from real runs, oldest first, each with a link", () => {
  const history = JSON.parse(read("bench/history/data-benchmark.json")) as History;
  assert.ok(history.runs.length >= 7);
  const ids = history.runs.map((r) => r.runId);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
  for (const run of history.runs) assert.ok(run.url.endsWith(`/actions/runs/${run.runId}`));
});

test("the release ref runs the benchmark job, and the docs deploy appends the scheduled runs to the history", () => {
  const release = read(".github/workflows/release.yml");
  assert.match(release, /performance:\n(?:.*\n)*?\s+uses: \.\/\.github\/workflows\/benchmark\.yml\n\s+with:\n\s+ref: refs\/tags\//);
  assert.match(release, /needs: \[verify, performance\]/);
  const deploy = read(".github/workflows/deploy-site.yml");
  assert.match(deploy, /workflows: \["data benchmark"\]/);
  assert.match(deploy, /scripts\/bench-history\.ts/);
  assert.match(deploy, /scripts\/perf-doc\.ts/);
  assert.match(read("docs/performance.md"), /https:\/\/velella\.sh\/mizzen\/performance\//);
});
