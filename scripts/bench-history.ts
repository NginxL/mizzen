// The published history of the scheduled `data benchmark` runs: bench/history/data-benchmark.json, oldest first.
// The docs build appends each scheduled run it has not seen, straight from that run's `bench-data` artifact, so no
// number on the performance page is typed by hand.
//
// Usage: node scripts/bench-history.ts [--history bench/history/data-benchmark.json] [--repo velella-sh/mizzen] [--limit 14]
//   Needs the `gh` CLI and a token that can read Actions artifacts. It adds the successful and failed scheduled runs
//   that are not in the history yet and rewrites the file; a run with no artifact is skipped.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BenchReport, Measurement } from "./bench-data.ts";

export interface HistoryRun {
  readonly runId: number;
  readonly url: string;
  readonly date: string;
  readonly commit: string;
  readonly conclusion: string;
  readonly runner?: string | undefined;
  readonly node?: string | undefined;
  readonly theme?: string | undefined;
  readonly measurements: readonly Partial<Measurement>[];
}

export interface History {
  readonly note: string;
  readonly runs: readonly HistoryRun[];
}

/** What a run keeps of its report: the numbers a reader compares, not the whole report. */
export function entry(meta: { runId: number; url: string; date: string; commit: string; conclusion: string }, report: BenchReport): HistoryRun {
  return {
    ...meta,
    runner: report.cpu,
    node: report.node,
    theme: report.theme,
    measurements: report.measurements.map((m) => ({
      records: m.records,
      case: m.case,
      ms: m.ms,
      ...(m.cpuMs === undefined ? {} : { cpuMs: m.cpuMs }),
      peakMb: m.peakMb,
      renderedPages: m.renderedPages,
      ...(m.timings === undefined ? {} : { timings: m.timings }),
    })),
  };
}

/** `history` with `run` added in run order; a run already in it is left as it is. */
export function append(history: History, run: HistoryRun): History {
  if (history.runs.some((r) => r.runId === run.runId)) return history;
  return { ...history, runs: [...history.runs, run].sort((a, b) => a.runId - b.runId) };
}

if (process.argv[1] && fileURLToPath(new URL(`file://${process.argv[1]}`)) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name: string, fallback: string): string => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 && args[at + 1] !== undefined ? (args[at + 1] as string) : fallback;
  };
  const path = value("history", fileURLToPath(new URL("../bench/history/data-benchmark.json", import.meta.url)));
  const repo = value("repo", "velella-sh/mizzen");
  const gh = (...a: string[]): string => execFileSync("gh", a, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  let history = JSON.parse(readFileSync(path, "utf8")) as History;
  const listed = JSON.parse(
    gh("run", "list", "--repo", repo, "--workflow", "benchmark.yml", "--event", "schedule", "--limit", value("limit", "14"), "--json", "databaseId,url,createdAt,headSha,conclusion"),
  ) as { databaseId: number; url: string; createdAt: string; headSha: string; conclusion: string }[];
  for (const run of listed) {
    if (run.conclusion === "" || history.runs.some((r) => r.runId === run.databaseId)) continue;
    const dir = mkdtempSync(join(tmpdir(), "bench-history-"));
    try {
      gh("run", "download", String(run.databaseId), "--repo", repo, "--name", "bench-data", "--dir", dir);
      const report = JSON.parse(readFileSync(join(dir, "bench-data.json"), "utf8")) as BenchReport;
      history = append(history, entry({ runId: run.databaseId, url: run.url, date: run.createdAt.slice(0, 10), commit: run.headSha, conclusion: run.conclusion }, report));
    } catch {
      console.error(`run ${run.databaseId} has no readable bench-data artifact; skipped`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  writeFileSync(path, `${JSON.stringify(history, null, 2)}\n`);
}
