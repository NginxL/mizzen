import type { AccuracyReport } from "../import/accuracy.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { OutputFile } from "./output.ts";
import type { SourcePos } from "./source.ts";

/** Banner disposition for a documentation version. */
export type VersionArchiveBanner = "none" | "unmaintained" | "unreleased";

/** Lifecycle state assigned to a migrated version. */
export type VersionArchiveState = "default" | "old" | "current";

/** Whether an archived or current page has an equivalent in the default version. */
export type VersionArchiveEquivalentStatus = "matched" | "missing";

/** One source page included in a version archive migration preview. */
export interface VersionArchivePageInput {
  /** Repository-relative source file path. */
  readonly file: string;
  /** Optional page title. */
  readonly title?: string;
  /** Optional explicit slug or permalink from front matter. */
  readonly slug?: string;
}

/** One page rename inside a version folder. */
export interface VersionArchiveRename {
  readonly from: string;
  readonly to: string;
  readonly version?: string;
}

/** One non-page file (such as a versioned sidebar) passed for explicit unsupported-content reporting. */
export interface VersionArchiveExtraFile {
  readonly file: string;
  readonly text?: string;
}

/** Pure input to {@link previewVersionArchive}. */
export interface VersionArchiveInput {
  /** Repository-relative label for `versions.json` (default `"versions.json"`). */
  readonly versionsFile?: string;
  /** Raw contents of `versions.json` (JSON array of version strings, newest first). */
  readonly versionsText?: string;
  /** Optional repository-relative label for `docusaurus.config.*`. */
  readonly configFile?: string;
  /** Optional raw contents of `docusaurus.config.*` for `routeBasePath`, `lastVersion`, and `versions` banners. */
  readonly configText?: string;
  /** Explicit default version override (e.g. `"2.0"` or `"v2.0"`). */
  readonly defaultVersion?: string;
  /** Site URL base (`""` or `/segment` without a trailing slash). Default `""`. */
  readonly base?: string;
  /** Docs route prefix (e.g. `"docs"` or `""`). Overrides config `routeBasePath` when supplied. */
  readonly routeBasePath?: string;
  /** Explicit documented destination URL used when a page has no equivalent in the default version. */
  readonly missingEquivalentUrl: string;
  /** Source pages across current and archived versions. */
  readonly pages: readonly VersionArchivePageInput[];
  /** Optional path renames inside version folders. */
  readonly renames?: readonly VersionArchiveRename[];
  /** Optional non-page files to report explicitly in diagnostics and accuracy. */
  readonly extraFiles?: readonly VersionArchiveExtraFile[];
}

/** Migrated route and relationship metadata for one source page. */
export interface VersionArchiveRoute {
  readonly source: string;
  readonly destination: string;
  /** Normalized Mizzen version folder (e.g. `"v2.0"`), or `null` for `current` docs. */
  readonly version: string | null;
  readonly state: VersionArchiveState;
  /** Path inside the version folder (after any matching rename). */
  readonly path: string;
  /** Served URL for this page; archived pages keep their versioned URL. */
  readonly url: string;
  /** Canonical URL for this page; default owns the unprefixed canonical, archived pages keep their own URL. */
  readonly canonicalUrl: string;
  /** Banner disposition for this version (`"none"`, `"unmaintained"`, or `"unreleased"`). */
  readonly banner: VersionArchiveBanner;
  /** Whether an equivalent page exists in the default version. */
  readonly equivalentStatus: VersionArchiveEquivalentStatus;
  /** Equivalent page URL in the default version, or `missingEquivalentUrl` when `equivalentStatus === "missing"`. */
  readonly equivalentUrl: string;
  readonly pos: SourcePos;
}

/** Per-version summary in deterministic version order. */
export interface VersionArchiveVersionSummary {
  readonly version: string | null;
  readonly sourceName: string;
  readonly state: VersionArchiveState;
  readonly banner: VersionArchiveBanner;
  readonly pageCount: number;
}

/** Result returned by {@link previewVersionArchive}. */
export interface VersionArchiveResult {
  readonly format: 1;
  readonly defaultVersion: string;
  readonly missingEquivalentUrl: string;
  readonly versions: readonly VersionArchiveVersionSummary[];
  readonly routes: readonly VersionArchiveRoute[];
  /** Deterministic `_data/versions.yml` output. */
  readonly versionsYml: OutputFile;
  /** Deterministic `_data/version-archives.json` output. */
  readonly archiveManifest: OutputFile;
  readonly diagnostics: readonly Diagnostic[];
  readonly accuracy: AccuracyReport;
}
