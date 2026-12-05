import type { AccuracyReport } from "../import/accuracy.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { OutputFile } from "./output.ts";
import type { SourcePos } from "./source.ts";

export type HostingConfigProvider = "netlify" | "vercel";

export interface HostingConfigImportInput {
  readonly from: HostingConfigProvider;
  /** Repository-relative source label used in diagnostics. */
  readonly file: string;
  readonly text: string;
  /** Optional site URL base path (`""` or `/segment` without a trailing slash). */
  readonly base?: string;
}

export interface HostingBuildSettings {
  readonly baseDir?: string;
  readonly publish?: string;
  readonly command?: string;
  readonly framework?: string;
  readonly installCommand?: string;
  readonly devCommand?: string;
}

export interface HostingHeaderRule {
  readonly source: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly pos: SourcePos;
}

export interface HostingRedirectRule {
  readonly source: string;
  readonly destination: string;
  readonly status?: number;
  readonly force?: boolean;
  readonly pos: SourcePos;
}

export interface HostingSemanticDifference {
  readonly field: string;
  readonly hostValue: unknown;
  readonly mizzenField?: string;
  readonly mizzenValue?: unknown;
  readonly reason: string;
  readonly pos: SourcePos;
}

export interface HostingConfigSummary {
  readonly build?: HostingBuildSettings;
  readonly base?: string;
  readonly headers: readonly HostingHeaderRule[];
  readonly redirects: readonly HostingRedirectRule[];
}

export interface HostingConfigImportResult {
  readonly format: 1;
  readonly provider: HostingConfigProvider;
  readonly source: string;
  readonly settings: HostingConfigSummary;
  /** Translated public Mizzen config fields (`source`, `base`, `redirects`). */
  readonly config: {
    readonly source?: string;
    readonly base?: string;
    readonly redirects: Readonly<Record<string, string>>;
  };
  /** Semantic differences reported at the relevant host fields. */
  readonly semanticDifferences: readonly HostingSemanticDifference[];
  /** Generated `mizzen.yml` output (deterministic UTF-8, LF line endings). */
  readonly output: OutputFile;
  readonly diagnostics: readonly Diagnostic[];
  readonly accuracy: AccuracyReport;
}
