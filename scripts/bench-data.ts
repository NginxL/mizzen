// Measures a build of the generated data site (fixtures/data-large) for each record count: a cold build with no cache, a
// warm build that restores the whole-build cache, and a build after one record changed. Each case runs in its own node
// process, so peak memory is that build's own, and runs `--runs` times (default 3); the median is reported. The result is
// printed as JSON. The script never fails on a time or a size: bench/budget.json and `--check` are the gate.
//
// With `--check bench/budget.json` it prints each measurement next to its budget (and into the CI job summary) and exits 1
// when one is over: that is the gate. Without it, nothing is asserted. Time is gated as the build process's CPU time (user
// plus system), which a busy shared runner does not move; wall time stays in the report and the table as information.
//
// Usage: node scripts/bench-data.ts [--records 1000,10000] [--runs 3] [--theme ../lateen] [--check bench/budget.json]
//        [--report saved.json]   with --report, check that saved report instead of measuring again (the gate test does this)
//        [--profile dir]         instead of the gate: profile the cold build and the one-record build at the first --records
//                                count, write one V8 CPU profile each into dir, and print the time per output (src/outputs/*.ts)
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { write } from "../fixtures/data-large/generate.ts";
import type { BuildTimings } from "../src/pipeline/build.ts";
import { checkCorpus, corpusTable, type CorpusMeasurement } from "../src/runtime/corpus.ts";

export const CASES = ["cold", "warm", "one-record", "search"] as const;
export type CaseName = (typeof CASES)[number];

export interface Measurement {
  readonly records: number;
  readonly case: CaseName;
  /** Median wall time of the runs, in milliseconds. Information once a budget gates CPU time. */
  readonly ms: number;
  /**
   * Median CPU time (user plus system) of the build process, in milliseconds. It is what the gate compares, because a
   * shared runner's wall time moves with its neighbours and CPU time does not. Absent from reports saved before it was
   * recorded, which are still gated on `ms`.
   */
  readonly cpuMs?: number | undefined;
  /** Median user CPU time of the build process, in milliseconds. */
  readonly userMs?: number | undefined;
  /** Median system CPU time of the build process, in milliseconds. */
  readonly systemMs?: number | undefined;
  /** Median peak resident memory of the build process, in megabytes. */
  readonly peakMb: number;
  readonly renderedPages: number;
  readonly cachedPages: number;
  /** Size of the search index in kilobytes for the `search` case (the `search` output alone, no render); 0 for the others. */
  readonly indexKb: number;
  /**
   * Median of each stage's time, when the pipeline reported them. Absent for `search`, which runs one output, and for
   * `warm`, a whole-build cache hit where no stage ran.
   */
  readonly timings?: BuildTimings | undefined;
}

export interface BenchReport {
  readonly node: string;
  readonly platform: string;
  readonly arch: string;
  /** The CPU model the benchmark ran on, so a published table says which machine its numbers belong to. */
  readonly cpu?: string;
  /** The version of the theme the benchmark rendered with, so a published number names its theme. */
  readonly theme?: string;
  readonly runs: number;
  readonly measurements: readonly Measurement[];
}

/** `{ theme }` from the theme's package.json, or nothing when it has no readable version. */
function themeVersion(themeRoot: string): { theme?: string } {
  try {
    const version = (JSON.parse(readFileSync(join(themeRoot, "package.json"), "utf8")) as { version?: unknown }).version;
    return typeof version === "string" ? { theme: version } : {};
  } catch {
    return {};
  }
}

export const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
};

export interface BudgetFile {
  readonly budgets: Readonly<
    Record<string, Readonly<Record<string, { readonly ms: number; readonly cpuMs?: number; readonly peakMb: number; readonly indexKb?: number }>>>
  >;
}

export interface BudgetRow {
  readonly records: number;
  readonly case: string;
  readonly metric: "ms" | "cpuMs" | "peakMb" | "indexKb";
  readonly measured: number;
  readonly budget: number;
  readonly ok: boolean;
  /** Wall time next to a CPU budget: shown, never failing. */
  readonly info?: true;
}

/**
 * Each measurement next to its budget. A measurement with no budget is not a row: the budget file decides what is gated.
 * When the budget has a CPU limit, CPU time is what is gated and wall time is an information row that never fails. A
 * report saved before CPU time was recorded has no CPU row to gate, so it is read and its memory is still gated.
 */
export function checkBudget(report: BenchReport, file: BudgetFile): BudgetRow[] {
  const rows: BudgetRow[] = [];
  for (const m of report.measurements) {
    const budget = file.budgets[String(m.records)]?.[m.case];
    if (budget === undefined) continue;
    const cpuGated = budget.cpuMs !== undefined;
    for (const metric of ["ms", "cpuMs", "peakMb", "indexKb"] as const) {
      const limit = budget[metric];
      const measured = m[metric];
      if (limit === undefined || measured === undefined) continue;
      const info = metric === "ms" && cpuGated;
      rows.push({ records: m.records, case: m.case, metric, measured, budget: limit, ok: info || measured <= limit, ...(info ? { info: true as const } : {}) });
    }
  }
  return rows;
}

/** A budget row the report never measured: the release check must fail rather than pass on the missing number. */
export interface MissingMeasurement {
  readonly records: number;
  readonly case: string;
}

/** Every `(records, case)` a budget declares with no measurement in the report, in fixed order. */
export function missingMeasurements(report: BenchReport, file: BudgetFile): MissingMeasurement[] {
  const measured = new Set(report.measurements.map((m) => `${m.records}\0${m.case}`));
  const missing: MissingMeasurement[] = [];
  for (const records of Object.keys(file.budgets).map(Number).sort((a, b) => a - b)) {
    for (const name of Object.keys(file.budgets[String(records)] ?? {}).sort()) {
      if (!measured.has(`${records}\0${name}`)) missing.push({ records, case: name });
    }
  }
  return missing;
}

/** The missing measurements as a sentence for the job summary. */
export function missingSummary(missing: readonly MissingMeasurement[]): string {
  if (missing.length === 0) return "";
  return `Missing measurements: ${missing.map((entry) => `${entry.records}/${entry.case}`).join(", ")}.\n`;
}
/** The rows as a Markdown table, for the CI job summary. */
export function budgetTable(rows: readonly BudgetRow[]): string {
  const lines = ["| Records | Case | Metric | Measured | Budget | |", "| ---: | --- | --- | ---: | ---: | --- |"];
  for (const r of rows) lines.push(`| ${r.records} | ${r.case} | ${r.metric === "ms" ? "ms" : r.metric === "cpuMs" ? "cpu ms" : r.metric === "peakMb" ? "MB" : "KB"} | ${r.measured} | ${r.budget} | ${r.info === true ? "info" : r.ok ? "ok" : "**over budget**"} |`);
  return `${lines.join("\n")}\n`;
}

const SELF = fileURLToPath(import.meta.url);

/** Peak memory and CPU time of this process so far, which is the whole child: it starts, builds once, and reports. */
function resources(): { peakMb: number; cpuMs: number; userMs: number; systemMs: number } {
  const usage = process.cpuUsage();
  return {
    peakMb: process.resourceUsage().maxRSS / 1024,
    cpuMs: (usage.user + usage.system) / 1000,
    userMs: usage.user / 1000,
    systemMs: usage.system / 1000,
  };
}

/** The `search` case: the site model and the search output alone, so indexing time and index size are not mixed with rendering. */
async function searchChild(args: Map<string, string>): Promise<void> {
  const { buildModel } = await import("../src/model/build.ts");
  const { search } = await import("../src/outputs/search.ts");
  const { site } = await buildModel(args.get("root") as string);
  const start = performance.now();
  const files = await search.run(site, {
    renderPage: async () => "",
    build: { root: args.get("root") as string, workers: 1 },
    report: () => undefined,
  });
  const ms = performance.now() - start;
  const indexKb = Math.round(files.reduce((total, file) => total + Buffer.byteLength(file.contents), 0) / 1024);
  console.log(JSON.stringify({ ms, ...resources(), renderedPages: 0, cachedPages: 0, indexKb }));
}

/** The child process: one build, reported as one JSON line. */
async function child(args: Map<string, string>): Promise<void> {
  if (args.has("search")) return searchChild(args);
  const { build } = await import("../src/pipeline/build.ts");
  const cache = args.get("cache") === "true";
  const start = performance.now();
  const result = await build({
    root: args.get("root") as string,
    out: args.get("out") as string,
    themeRoot: args.get("theme") as string,
    defaultLayout: "doc",
    cache,
    ...(cache ? { cacheDir: args.get("cache-dir") as string } : {}),
  });
  const ms = performance.now() - start;
  console.log(
    JSON.stringify({
      ms,
      ...resources(),
      renderedPages: result.renderedPages,
      cachedPages: result.cachedPages,
      indexKb: 0,
      ...(result.timings === undefined ? {} : { timings: result.timings }),
    }),
  );
}

interface Run {
  readonly ms: number;
  readonly cpuMs: number;
  readonly userMs: number;
  readonly systemMs: number;
  readonly peakMb: number;
  readonly renderedPages: number;
  readonly cachedPages: number;
  readonly indexKb: number;
  readonly timings?: BuildTimings | undefined;
}

function runChild(opts: {
  root: string;
  out: string;
  cacheDir: string;
  cache: boolean;
  theme: string;
  search?: boolean;
  /** Write a V8 CPU profile of this child to `<dir>/<name>.cpuprofile`. */
  profile?: { readonly dir: string; readonly name: string };
}): Run {
  const result = spawnSync(
    process.execPath,
    [
      "--no-warnings",
      ...(opts.profile === undefined ? [] : ["--cpu-prof", "--cpu-prof-dir", opts.profile.dir, "--cpu-prof-name", `${opts.profile.name}.cpuprofile`]),
      SELF,
      "--child", "--root", opts.root, "--out", opts.out, "--cache-dir", opts.cacheDir, "--cache", String(opts.cache), "--theme", opts.theme, ...(opts.search === true ? ["--search"] : []),
    ],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(`bench child failed (${result.status}): ${result.stderr}`);
  return JSON.parse(result.stdout.trim().split("\n").at(-1) as string) as Run;
}

/** Changes the summary of one release in the middle of the file, differently on every run. */
export function editOneRecord(root: string, records: number, run: number): void {
  const file = join(root, "_data", "releases.json");
  const text = readFileSync(file, "utf8");
  const mid = Math.max(1, Math.floor(records / 4));
  const needle = `"summary": "Release ${mid} `;
  if (!text.includes(needle)) throw new Error(`bench: release ${mid} not found in ${file}`);
  writeFileSync(file, text.replace(needle, `${needle}(edit ${run}) `));
}

interface CpuProfileNode {
  readonly id: number;
  readonly callFrame: { readonly url: string };
  readonly children?: readonly number[];
}
interface CpuProfile {
  readonly nodes: readonly CpuProfileNode[];
  readonly samples: readonly number[];
  readonly timeDeltas: readonly number[];
}

/**
 * Milliseconds of CPU time per output, from a V8 CPU profile: each sample belongs to the nearest `src/outputs/<name>.ts`
 * frame on its stack (the output itself and everything it calls), and samples with none are left out. Sorted by time
 * descending, then name, so the summary is stable.
 */
export function outputTimes(profile: CpuProfile): Map<string, number> {
  const parent = new Map<number, number>();
  const output = new Map<number, string | undefined>();
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) parent.set(child, node.id);
    output.set(node.id, /\/src\/outputs\/([^/]+)\.ts$/.exec(node.callFrame.url)?.[1]);
  }
  const owner = new Map<number, string | undefined>();
  const ownerOf = (id: number): string | undefined => {
    if (owner.has(id)) return owner.get(id);
    const own = output.get(id);
    const found = own ?? (parent.has(id) ? ownerOf(parent.get(id) as number) : undefined);
    owner.set(id, found);
    return found;
  };
  const totals = new Map<string, number>();
  profile.samples.forEach((id, i) => {
    const name = ownerOf(id);
    if (name === undefined) return;
    totals.set(name, (totals.get(name) ?? 0) + (profile.timeDeltas[i] as number) / 1000);
  });
  return new Map([...totals].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
}

export interface ProfileSummary {
  readonly records: number;
  readonly node: string;
  readonly cpu: string;
  readonly cold: { readonly ms: number; readonly timings?: BuildTimings | undefined };
  readonly oneRecord: { readonly ms: number; readonly renderedPages: number; readonly timings?: BuildTimings | undefined };
  /** CPU time per output in the two builds, most expensive on the one-record build first. */
  readonly outputs: readonly { readonly output: string; readonly coldMs: number; readonly oneRecordMs: number }[];
}

/** Profiles the cold build and the one-record build at one record count; the profiles are written into `dir`. */
export function profile(options: { records: number; theme: string; dir: string }): ProfileSummary {
  const parent = mkdtempSync(join(tmpdir(), "mizzen-bench-profile-"));
  try {
    const root = join(parent, "site");
    write(root, options.records);
    const base = { root, out: join(parent, "out"), cacheDir: join(parent, "cache"), theme: options.theme };
    mkdirSync(options.dir, { recursive: true });
    const cold = runChild({ ...base, cache: false, profile: { dir: options.dir, name: `cold-${options.records}` } });
    runChild({ ...base, cache: true }); // fills the cache; not profiled
    editOneRecord(root, options.records, 1);
    const one = runChild({ ...base, cache: true, profile: { dir: options.dir, name: `one-record-${options.records}` } });
    const read = (name: string): Map<string, number> =>
      outputTimes(JSON.parse(readFileSync(join(options.dir, `${name}-${options.records}.cpuprofile`), "utf8")) as CpuProfile);
    const coldTimes = read("cold");
    const oneTimes = read("one-record");
    const names = [...new Set([...coldTimes.keys(), ...oneTimes.keys()])];
    const outputs = names
      .map((output) => ({ output, coldMs: Math.round(coldTimes.get(output) ?? 0), oneRecordMs: Math.round(oneTimes.get(output) ?? 0) }))
      .sort((a, b) => b.oneRecordMs - a.oneRecordMs || (a.output < b.output ? -1 : 1));
    return {
      records: options.records,
      node: process.version,
      cpu: cpus()[0]?.model ?? "unknown",
      cold: { ms: Math.round(cold.ms), ...(cold.timings === undefined ? {} : { timings: cold.timings }) },
      oneRecord: { ms: Math.round(one.ms), renderedPages: one.renderedPages, ...(one.timings === undefined ? {} : { timings: one.timings }) },
      outputs,
    };
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

export function bench(options: { records: readonly number[]; runs: number; theme: string }): BenchReport {
  const measurements: Measurement[] = [];
  const parent = mkdtempSync(join(tmpdir(), "mizzen-bench-data-"));
  try {
    for (const records of options.records) {
      const root = join(parent, `site-${records}`);
      write(root, records);
      const out = join(parent, `out-${records}`);
      const cacheDir = join(parent, `cache-${records}`);
      const base = { root, out, cacheDir, theme: options.theme };
      const summarize = (name: CaseName, runs: readonly Run[]): void => {
        const timed = runs.flatMap((run) => (run.timings === undefined ? [] : [run.timings]));
        const stage = (key: keyof BuildTimings): number => Math.round(median(timed.map((timing) => timing[key])));
        measurements.push({
          records,
          case: name,
          ms: Math.round(median(runs.map((r) => r.ms))),
          cpuMs: Math.round(median(runs.map((r) => r.cpuMs))),
          userMs: Math.round(median(runs.map((r) => r.userMs))),
          systemMs: Math.round(median(runs.map((r) => r.systemMs))),
          peakMb: Math.round(median(runs.map((r) => r.peakMb))),
          renderedPages: median(runs.map((r) => r.renderedPages)),
          cachedPages: median(runs.map((r) => r.cachedPages)),
          indexKb: Math.round(median(runs.map((r) => r.indexKb))),
          ...(timed.length === 0
            ? {}
            : {
                timings: {
                  dataMs: stage("dataMs"),
                  renderMs: stage("renderMs"),
                  outputsMs: stage("outputsMs"),
                  writeMs: stage("writeMs"),
                },
              }),
        });
      };
      const cold = Array.from({ length: options.runs }, () => runChild({ ...base, cache: false }));
      summarize("cold", cold);
      runChild({ ...base, cache: true }); // fills the cache; not measured
      const warm = Array.from({ length: options.runs }, () => runChild({ ...base, cache: true }));
      summarize("warm", warm);
      const one = Array.from({ length: options.runs }, (_, i) => {
        editOneRecord(root, records, i + 1);
        return runChild({ ...base, cache: true });
      });
      summarize("one-record", one);
      summarize("search", Array.from({ length: options.runs }, () => runChild({ ...base, cache: false, search: true })));
      rmSync(join(parent, `site-${records}`), { recursive: true, force: true });
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
  return { node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model ?? "unknown", ...themeVersion(options.theme), runs: options.runs, measurements };
}

if (process.argv[1] && fileURLToPath(new URL(`file://${process.argv[1]}`)) === SELF) {
  const argv = process.argv.slice(2);
  const named = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a.startsWith("--")) named.set(a.slice(2), argv[i + 1]?.startsWith("--") || argv[i + 1] === undefined ? "true" : (argv[++i] as string));
  }
  if (named.has("child")) {
    await child(named);
  } else {
    const records = (named.get("records") ?? "1000,10000").split(",").map(Number);
    const runs = Number(named.get("runs") ?? "3");
    const theme = fileURLToPath(new URL(named.get("theme") ?? "../../lateen", import.meta.url));
    mkdirSync(tmpdir(), { recursive: true });
    const profileDir = named.get("profile");
    if (profileDir !== undefined) {
      const summary = profile({ records: records[0] as number, theme, dir: profileDir });
      writeFileSync(join(profileDir, `profile-${summary.records}.json`), `${JSON.stringify(summary, null, 2)}\n`);
      console.log(JSON.stringify(summary, null, 2));
      process.exit(0);
    }
    const saved = named.get("report");
    const report = saved === undefined ? bench({ records, runs, theme }) : (JSON.parse(readFileSync(saved, "utf8")) as BenchReport);
    console.log(JSON.stringify(report, null, 2));
    const budgetPath = named.get("check");
    if (budgetPath !== undefined) {
      const budgets = JSON.parse(readFileSync(budgetPath, "utf8")) as BudgetFile;
      const rows = checkBudget(report, budgets);
      const missing = missingMeasurements(report, budgets);
      const table = `${missingSummary(missing)}${budgetTable(rows)}`;
      console.error(table);
      if (process.env.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Data benchmark\n\n${table}`);
      if (rows.some((r) => !r.ok) || missing.length > 0) process.exitCode = 1;
    }
    const corpusPath = named.get("corpus");
    if (corpusPath !== undefined) {
      const measurements = JSON.parse(readFileSync(corpusPath, "utf8")) as readonly CorpusMeasurement[];
      const check = checkCorpus(measurements);
      const table = corpusTable(check);
      console.error(table);
      for (const problem of check.problems) console.error(problem.message);
      if (process.env.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Scale corpora\n\n${table}`);
      if (check.problems.length > 0) process.exitCode = 1;
    }
  }
}
