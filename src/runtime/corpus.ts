/**
 * The scale corpora and their predeclared budgets (#1837).
 *
 * A corpus is a fixture size in the four dimensions a large installation grows in: pages, blocks, repositories,
 * and concurrent sessions. Its budget is the CPU time and peak memory one measured run may use. The numbers are
 * declared here, before a measurement exists, so a benchmark cannot quietly move the line it is compared against.
 *
 * The public input is a {@link CorpusMeasurement}: the corpus id a run measured, the dimensions it actually had,
 * the CPU time and peak memory it used, and an optional baseline to compare against. The output is a
 * {@link CorpusCheck}: the measurements next to their budget and every problem that must fail a release check.
 * Missing measurements and measurements of a different corpus are problems, not silence.
 */

/** The dimensions a scale corpus declares. */
export interface CorpusDimensions {
  /** Source pages the fixture writes. */
  readonly pages: number;
  /** Content blocks those pages hold. */
  readonly blocks: number;
  /** Repositories the fixture serves. */
  readonly repositories: number;
  /** Concurrent sessions the fixture opens. */
  readonly sessions: number;
}

/** What one measured run may use. */
export interface CorpusBudget {
  /** CPU time in milliseconds. */
  readonly cpuMs: number;
  /** Peak resident memory in megabytes. */
  readonly memoryMb: number;
}

/** One declared fixture and its budget. */
export interface ScaleCorpus {
  /** Stable id, such as `scale-small`. */
  readonly id: string;
  /** The fixture's declared size. */
  readonly dimensions: CorpusDimensions;
  readonly budget: CorpusBudget;
}

/** One measured run: the same dimensions and resources a corpus declares. */
export interface CorpusMeasurement {
  readonly id: string;
  readonly dimensions: CorpusDimensions;
  readonly cpuMs: number;
  readonly memoryMb: number;
}

/** One problem a check found. */
export interface CorpusProblem {
  /** The corpus the problem is about. */
  readonly corpus: string;
  /** Stable code, such as `corpus.over-budget`. */
  readonly code: string;
  readonly message: string;
}

/** The result of comparing measurements with the declared corpora. */
export interface CorpusCheck {
  /** Every corpus with its measurement and budget, in declaration order. */
  readonly rows: readonly {
    readonly corpus: string;
    readonly dimensions: CorpusDimensions;
    readonly budget: CorpusBudget;
    readonly measured?: CorpusMeasurement | undefined;
    readonly ok: boolean;
  }[];
  /** Missing, mismatched, or over-budget measurements; empty means every corpus passed. */
  readonly problems: readonly CorpusProblem[];
}

/**
 * The declared corpora. The small fixture is cheap enough to run on every CI job; the large one is the shape of a
 * real multi-repository install and runs in the scheduled benchmark. A budget equal to the measurement passes.
 */
export const SCALE_CORPORA: readonly ScaleCorpus[] = [
  {
    id: "scale-small",
    dimensions: { pages: 100, blocks: 300, repositories: 3, sessions: 4 },
    budget: { cpuMs: 60_000, memoryMb: 512 },
  },
  {
    id: "scale-large",
    dimensions: { pages: 10_000, blocks: 60_000, repositories: 25, sessions: 32 },
    budget: { cpuMs: 900_000, memoryMb: 8_192 },
  },
];

/** Every dimension in a fixed order, for messages and tables. */
export const CORPUS_DIMENSIONS = ["pages", "blocks", "repositories", "sessions"] as const;

/** A dimension difference between a declared and a measured corpus. */
function mismatch(declared: CorpusDimensions, measured: CorpusDimensions): string | undefined {
  for (const dimension of CORPUS_DIMENSIONS) {
    if (declared[dimension] !== measured[dimension]) {
      return `\`${dimension}\` is ${measured[dimension]}, declared ${declared[dimension]}`;
    }
  }
  return undefined;
}

/**
 * Compares measurements with the declared corpora, in declaration order. A missing measurement, a measurement of
 * another fixture, and a measurement over either budget each add one problem, so a release check fails instead of
 * passing on an absent number.
 */
export function checkCorpus(
  measurements: readonly CorpusMeasurement[],
  corpora: readonly ScaleCorpus[] = SCALE_CORPORA,
): CorpusCheck {
  const byId = new Map<string, CorpusMeasurement>();
  for (const measurement of measurements) {
    if (!byId.has(measurement.id)) byId.set(measurement.id, measurement);
  }

  const rows: {
    corpus: string;
    dimensions: CorpusDimensions;
    budget: CorpusBudget;
    measured?: CorpusMeasurement;
    ok: boolean;
  }[] = [];
  const problems: CorpusProblem[] = [];
  for (const corpus of corpora) {
    const measured = byId.get(corpus.id);
    const row: { corpus: string; dimensions: CorpusDimensions; budget: CorpusBudget; measured?: CorpusMeasurement; ok: boolean } = {
      corpus: corpus.id,
      dimensions: corpus.dimensions,
      budget: corpus.budget,
      ok: false,
    };
    rows.push(row);
    if (measured === undefined) {
      problems.push({
        corpus: corpus.id,
        code: "corpus.missing",
        message: `No measurement for corpus \`${corpus.id}\`; every declared fixture must run.`,
      });
      continue;
    }
    const different = mismatch(corpus.dimensions, measured.dimensions);
    if (different !== undefined) {
      problems.push({
        corpus: corpus.id,
        code: "corpus.dimensions",
        message: `The measurement for \`${corpus.id}\` is another fixture: ${different}.`,
      });
      continue;
    }
    if (measured.cpuMs > corpus.budget.cpuMs) {
      problems.push({
        corpus: corpus.id,
        code: "corpus.over-budget",
        message: `\`${corpus.id}\` used ${measured.cpuMs} ms of CPU; the budget is ${corpus.budget.cpuMs} ms.`,
      });
    }
    if (measured.memoryMb > corpus.budget.memoryMb) {
      problems.push({
        corpus: corpus.id,
        code: "corpus.over-budget",
        message: `\`${corpus.id}\` used ${measured.memoryMb} MB of memory; the budget is ${corpus.budget.memoryMb} MB.`,
      });
    }
    row.measured = measured;
    row.ok = problems.every((problem) => problem.corpus !== corpus.id);
  }
  return { rows, problems };
}

/** The rows as a Markdown table, for a job summary or a release report. */
export function corpusTable(check: CorpusCheck): string {
  const lines = [
    "| Corpus | Pages | Blocks | Repositories | Sessions | CPU ms | Budget ms | MB | Budget MB | |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  const over = new Set(check.problems.filter((problem) => problem.code !== "corpus.missing").map((problem) => problem.corpus));
  for (const row of check.rows) {
    const measured = row.measured;
    lines.push(
      `| ${row.corpus} | ${row.dimensions.pages} | ${row.dimensions.blocks} | ${row.dimensions.repositories} | ${row.dimensions.sessions} | ` +
        `${measured?.cpuMs ?? "–"} | ${row.budget.cpuMs} | ${measured?.memoryMb ?? "–"} | ${row.budget.memoryMb} | ${measured === undefined ? "missing" : over.has(row.corpus) ? "**over budget**" : "ok"} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
