/**
 * The public migration proof card: how faithfully one import carried pages, blocks, links, and assets, with every
 * manual item a person still has to resolve. The card is one canonical JSON document built from the accuracy and
 * coverage reports the import command already computes; it adds no second migration vocabulary.
 */
import type { Diagnostic } from "./diagnostic.ts";

/** Migrated files or blocks by how faithfully the import carried them. */
export interface MigrationProofCounts {
  readonly full: number;
  readonly approximate: number;
  readonly manual: number;
}

/** One coverage measure before and after the conversion. */
export interface MigrationProofCoverage {
  readonly blocks: number;
  readonly links: number;
  readonly assets: number;
  readonly unsupported: number;
}

/** One manual item the card publishes, positioned in its source file. */
export interface MigrationProofItem {
  /** Input path relative to the source root, `/`-separated. */
  readonly source: string;
  /** 1-based line in the input file. */
  readonly line: number;
  /** What a person still has to do. */
  readonly note: string;
}

/** The public card, one canonical JSON document. */
export interface MigrationProofCard {
  readonly version: 1;
  readonly format: "mizzen-migration-proof-card";
  /** True exactly when no file and no block needs a person. */
  readonly complete: boolean;
  readonly files: MigrationProofCounts;
  readonly blocks: MigrationProofCounts;
  readonly coverage: { readonly before: MigrationProofCoverage; readonly after: MigrationProofCoverage };
  /** Every public manual block, sorted by source and line. */
  readonly unresolved: readonly MigrationProofItem[];
  /** Manual items omitted because their source is not public. */
  readonly withheld: number;
}

/** What the builder produced: a card, or every reason it refused the reports. */
export interface MigrationProofCardResult {
  readonly card?: MigrationProofCard;
  readonly diagnostics: readonly Diagnostic[];
}
