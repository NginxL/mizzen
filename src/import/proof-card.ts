/**
 * Build the public migration proof card from an import's accuracy and coverage reports (#1655).
 *
 * The card answers two questions without running the importer: how much of the source arrived, and what still needs a
 * person. Counts are recomputed from the reports' files, so the bytes do not depend on the order the reports list
 * them, and `complete` is derived: one manual file or block makes it false. The builder is a public filter as well as
 * a renderer. It publishes no destination, content, raw output, or machine-local path; a manual item whose source is
 * not in `public` is withheld and counted, and a note that quotes a machine-local path is replaced while the item stays
 * visible. Refusing an unsafe report returns a positioned diagnostic and no card.
 */
import type { Diagnostic } from "../contracts/index.ts";
import type {
  MigrationProofCard,
  MigrationProofCardResult,
  MigrationProofCounts,
  MigrationProofCoverage,
  MigrationProofItem,
} from "../contracts/migration-proof-card.ts";
import { MIGRATION_PROOF_CARD_VERSION } from "../contracts/version.ts";
import { canonicalJson } from "../data/lock.ts";
import type { AccuracyReport } from "./accuracy.ts";
import type { ImportAccuracy } from "./contract.ts";
import type { CoverageCounts, CoverageReport } from "./coverage.ts";

/** The reports the import command computes, and the source paths a public card may name. */
export interface MigrationProofCardInput {
  readonly accuracy: AccuracyReport;
  readonly coverage: CoverageReport;
  /** Input paths a public card may name; every other manual item is withheld. */
  readonly public: readonly string[];
}

/** The note a manual item keeps when the report's own note cannot be published. */
const REPLACED = "needs a person";

/** A machine-local absolute path, as a note might quote it. */
const LOCAL_PATH = /(?:^|[\s(`"'])(?:\/(?:Users|home|private|var|tmp|root|opt|mnt|srv|Volumes)\/|[A-Za-z]:[\\/]|\\\\)/u;

/** A relative, `/`-separated path with no empty, `.`, or `..` segment. */
function relativePath(path: string): boolean {
  return (
    path !== "" &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !/^[A-Za-z]:/u.test(path) &&
    !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  );
}

/** A diagnostic at one input report entry or one manual block. */
function finding(id: string, severity: "error" | "warning", message: string, file: string, line: number): Diagnostic {
  return { id, severity, message, pos: { file, line, column: 1, endLine: line, endColumn: 1 } };
}

/** Counts statuses, always naming all three in the same order. */
function tally(statuses: readonly ImportAccuracy[]): MigrationProofCounts {
  return {
    full: statuses.filter((status) => status === "full").length,
    approximate: statuses.filter((status) => status === "approximate").length,
    manual: statuses.filter((status) => status === "manual").length,
  };
}

/** Sums the four coverage measures, always naming all four in the same order. */
function sum(counts: readonly CoverageCounts[]): MigrationProofCoverage {
  return {
    blocks: counts.reduce((total, entry) => total + entry.blocks, 0),
    links: counts.reduce((total, entry) => total + entry.links, 0),
    assets: counts.reduce((total, entry) => total + entry.assets, 0),
    unsupported: counts.reduce((total, entry) => total + entry.unsupported, 0),
  };
}

/**
 * Builds the card, or refuses the reports. A manual file whose source is not relative is an error and no card is
 * returned; a public manual block becomes one unresolved item, and one whose source is not public is withheld.
 */
export function migrationProofCardOf(input: MigrationProofCardInput): MigrationProofCardResult {
  const publicPaths = new Set(input.public);
  const diagnostics: Diagnostic[] = [];
  const unresolved: MigrationProofItem[] = [];
  let withheld = 0;
  for (const [index, file] of input.accuracy.files.entries()) {
    if (file.status !== "manual") continue;
    if (!relativePath(file.source)) {
      diagnostics.push(
        finding(
          "migration-proof-card.report",
          "error",
          "a manual file's source is not a relative path; build the card from an importer's report.",
          "accuracy.files",
          index + 1,
        ),
      );
      continue;
    }
    const manual = file.blocks.filter((block) => block.status === "manual");
    if (!publicPaths.has(file.source)) {
      withheld += manual.length === 0 ? 1 : manual.length;
      continue;
    }
    if (manual.length === 0) {
      unresolved.push({ source: file.source, line: 1, note: REPLACED });
      continue;
    }
    for (const block of manual) {
      const note = block.note ?? REPLACED;
      if (LOCAL_PATH.test(note)) {
        diagnostics.push(
          finding("migration-proof-card.note", "warning", `a note named a machine-local path; it is replaced with "${REPLACED}".`, file.source, block.line),
        );
        unresolved.push({ source: file.source, line: block.line, note: REPLACED });
      } else {
        unresolved.push({ source: file.source, line: block.line, note });
      }
    }
  }
  if (diagnostics.some((entry) => entry.severity === "error")) return { diagnostics };
  const files = tally(input.accuracy.files.map((file) => file.status));
  const blocks = tally(input.accuracy.files.flatMap((file) => file.blocks.map((block) => block.status)));
  const card: MigrationProofCard = {
    version: MIGRATION_PROOF_CARD_VERSION,
    format: "mizzen-migration-proof-card",
    complete: files.manual === 0 && blocks.manual === 0,
    files,
    blocks,
    coverage: {
      before: sum(input.coverage.files.map((file) => file.before)),
      after: sum(input.coverage.files.map((file) => file.after)),
    },
    unresolved: unresolved.sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : a.line - b.line)),
    withheld,
  };
  return { card, diagnostics };
}

/** The card as canonical JSON and one trailing line feed. */
export function migrationProofCardJson(card: MigrationProofCard): string {
  return `${canonicalJson(card)}\n`;
}
