import type { Diagnostic } from "./diagnostic.ts";
import type { OutputFile } from "./output.ts";
import type { SourcePos } from "./source.ts";
import type { AccuracyReport } from "../import/accuracy.ts";

export type RedirectFormat = "netlify" | "vercel" | "cloudflare";

export interface RedirectFormatInput {
  readonly from: RedirectFormat;
  readonly to: RedirectFormat;
  /** Repository-relative source label used in diagnostics. */
  readonly file: string;
  readonly text: string;
  readonly base?: string;
  /** Site origin for detecting loops through absolute destinations. */
  readonly origin?: string;
}

/** An ordered, literal redirect, with both paths expressed at the deployment root. */
export interface RedirectRule {
  readonly source: string;
  readonly destination: string;
  readonly status: 301 | 302 | 303 | 307 | 308;
  readonly query: "forward" | "merge" | "replace" | "netlify-native";
  readonly shadowsAssets: boolean;
  readonly pos: SourcePos;
}

export interface RedirectFormatResult {
  readonly format: 1;
  readonly rules: readonly RedirectRule[];
  readonly output: OutputFile;
  readonly diagnostics: readonly Diagnostic[];
  readonly accuracy: AccuracyReport;
}
