/**
 * The Public Stability and Migration contract (#1619, #1624, #1627): one versioned snapshot of the CLI, schema, and
 * SDK surface, the migration from the earlier snapshot version, and the compatibility verdict for a candidate.
 *
 * These types are type-only. The reader, migration, and check live in `../stability/index.ts`.
 */

/** One public surface a release promises. */
export type StabilitySurface = "cli" | "schema" | "sdk";

/** Whether an entry is still advertised or is inside its deprecation window. */
export type StabilityState = "active" | "deprecated";

/** One named thing on one surface. */
export interface StabilityEntry {
  readonly surface: StabilitySurface;
  /** The command, schema name, or SDK export. */
  readonly id: string;
  readonly state: StabilityState;
  /** What a deprecated entry becomes. */
  readonly replacement?: string;
  /** The first release that may remove a deprecated entry. */
  readonly removeIn?: string;
}

/** The surface of one release, as version 1 reads and writes it. */
export interface StabilitySnapshot {
  readonly version: 1;
  /** The release whose surface this is, as a semver string. */
  readonly package: string;
  readonly entries: readonly StabilityEntry[];
}

/** The earlier fixture: one release and a flat list of `surface:id` strings. */
export interface StabilitySnapshotV0 {
  readonly version: 0;
  readonly package: string;
  readonly surface: readonly string[];
}

/** A positioned refusal. An invalid document never returns a partial snapshot. */
export interface StabilityProblem {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/** What parsing one snapshot observed. */
export interface StabilityParseResult {
  readonly snapshot?: StabilitySnapshot;
  readonly problems: readonly StabilityProblem[];
}

/** What migrating a version-0 or version-1 document observed. */
export interface StabilityMigrationResult {
  readonly version: 1;
  readonly snapshot?: StabilitySnapshot;
  readonly problems: readonly StabilityProblem[];
}

/** How one entry changed between the baseline and the candidate. */
export type StabilityChangeKind = "added" | "removed" | "deprecated";

/** One difference, with the snapshot position that holds the entry. */
export interface StabilityChange {
  readonly surface: string;
  readonly id: string;
  readonly change: StabilityChangeKind;
  /** True for a removal, whatever its announcement. */
  readonly breaking: boolean;
  /** True when a removal was deprecated, had a replacement, and reached `removeIn`. */
  readonly announced: boolean;
  /** `/entries/<i>` in the baseline for a removal, in the candidate for an addition or deprecation. */
  readonly path: string;
  readonly replacement?: string;
}

/** The compatibility verdict for one candidate release. */
export interface StabilityReport {
  readonly version: 1;
  readonly baseline: string;
  readonly candidate: string;
  /** True exactly when `problems` is empty. */
  readonly passed: boolean;
  /** Added, removed, and newly deprecated entries, sorted by surface, id, then kind. */
  readonly changes: readonly StabilityChange[];
  readonly problems: readonly StabilityProblem[];
}
