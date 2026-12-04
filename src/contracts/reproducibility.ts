/**
 * The versioned Public Reproducibility Comparison (#1659, #1662, #1667): one shareable JSON document and HTML page
 * that compares two isolated builds recorded by `mizzen build --diagnose`.
 *
 * The comparison reuses the existing build record: locked input digests, the effective config digest, the tool and
 * environment values, and the output digests. Two builds are `reproduced` only when every locked input, the config,
 * the tools, and every output digest agree. A digest difference is never reported as reproduced, and the first
 * difference is named with the category and path that explains it. An environment-only difference is reported but
 * does not by itself make the bytes different, so it stays visible without turning identical output into a failure.
 *
 * The artifact is public by construction: only input and output paths named in `public` appear; every other differing
 * path is counted as withheld. There is no timestamp, host name, network read, or absolute path.
 *
 * `createReproducibilityComparison`, `reproducibilityComparisonJson`, and `reproducibilityComparisonHtml` live in
 * `../reproduce/comparison.ts`; the build record converter `reproducibilityBuildOf` lives there too. The contract
 * types here are type-only and add no runtime export.
 */
import type { SourcePos } from "./source.ts";

/** The Public Reproducibility Comparison format this release writes. Only 1 exists. */
export type ReproducibilityComparisonVersion = 1;

/** The categories two isolated builds are compared by, in the order the report names them. */
export type ReproducibilityCategory = "inputs" | "config" | "tools" | "environment" | "outputs";

/** Whether two builds recorded the same bytes from the same locked inputs. */
export type ReproducibilityVerdict = "reproduced" | "diverged";

/** The tool versions that produced one build. */
export interface ReproducibilityTools {
  readonly mizzen: string;
  readonly node: string;
  readonly theme: {
    readonly name: string;
    readonly version: string;
  };
}

/** The environment values that can change what a build writes. */
export interface ReproducibilityEnvironment {
  readonly timezone: string;
  readonly locale: string;
  readonly lang?: string;
  readonly sourceDateEpoch?: string;
}

/** The locked inputs one build read, as path to SHA-256, and the effective config digest. */
export interface ReproducibilityBuildInputs {
  readonly locks: Readonly<Record<string, string>>;
  readonly data: Readonly<Record<string, string>>;
  readonly content: Readonly<Record<string, string>>;
}

/** One isolated build as the comparison reads it. */
export interface ReproducibilityBuild {
  /** Public build id, unique in one input, such as `clean-a`. */
  readonly id: string;
  /** Every locked input, relative to the site root with forward slashes. */
  readonly inputs: ReproducibilityBuildInputs;
  /** The effective configuration: its digest and the reference date a build pinned, when it pinned one. */
  readonly config: {
    readonly sha256: string;
    readonly referenceDate?: string;
  };
  readonly tools: ReproducibilityTools;
  readonly environment: ReproducibilityEnvironment;
  /** The whole-output digest and every published file's digest. */
  readonly outputs: {
    readonly hash: string;
    readonly files: Readonly<Record<string, string>>;
  };
}

/**
 * Everything a caller hands to the comparison: exactly two build records and the input and output paths a public
 * artifact may name.
 */
export interface ReproducibilityComparisonInput {
  /** `REPRODUCIBILITY_COMPARISON_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** Exactly two isolated builds; they are sorted by id, so input order changes nothing. */
  readonly builds: readonly ReproducibilityBuild[];
  /** The input and output paths a public artifact may name; every other differing path is withheld. */
  readonly public: readonly string[];
}

/** One differing value: its category, path or field, and the two digests when both sides have one. */
export interface ReproducibilityDifference {
  readonly category: ReproducibilityCategory;
  /** A field such as `timezone`, or a path such as `content/index.md`. */
  readonly path: string;
  readonly before?: string;
  readonly after?: string;
}

/** One build's public identity: its id, the receipt of its record, and its whole-output digest. */
export interface ReproducibilityBuildReceipt {
  readonly id: string;
  /** SHA-256 of the canonical build record, so a reader can recompute it from that record. */
  readonly receipt: string;
  /** The whole-output digest the build recorded. */
  readonly outputs: string;
}

/** The public comparison: deterministic canonical JSON or one HTML page. */
export interface ReproducibilityComparison {
  /** `REPRODUCIBILITY_COMPARISON_VERSION`; this release writes only 1. */
  readonly version: 1;
  readonly format: "mizzen-reproducibility-comparison";
  /** SHA-256 of the canonical report without `id`, so two producers agree. */
  readonly id: string;
  /** The two builds, sorted by id. */
  readonly builds: readonly ReproducibilityBuildReceipt[];
  readonly verdict: ReproducibilityVerdict;
  /** One sentence saying what the verdict rests on and, for a divergence, the first difference. */
  readonly reason: string;
  /** The first difference a public artifact may name, in category then path order; absent when none is public. */
  readonly first?: ReproducibilityDifference;
  /** Every differing value that may be public, in category then path order. */
  readonly differences: readonly ReproducibilityDifference[];
  /** How many differing values are left out because their path is not public. */
  readonly withheld: number;
}

/** One reason the comparison refused an input, positioned by the JSON Pointer to the offending value. */
export interface ReproducibilityProblem {
  /** JSON Pointer to the offending value, such as `/builds/0/outputs/hash`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `reproducibility-comparison.digest`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
  /** The exact input source the problem concerns, when the input carries one. */
  readonly pos?: SourcePos;
}

/** The result of building: the report only when every input value passed. */
export interface ReproducibilityComparisonResult {
  readonly report?: ReproducibilityComparison;
  readonly problems: readonly ReproducibilityProblem[];
}
