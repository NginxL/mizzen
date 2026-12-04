/**
 * The Read the Docs host configuration as data: every setting the source declares and the line that declares it,
 * whether Mizzen carries the setting, the pinned tool versions, and the Sphinx docs folder and builder the import
 * reads. A setting the import does not carry is named with its position; it is never silently mapped or dropped.
 */
import type { Diagnostic } from "./diagnostic.ts";

/** Whether Mizzen carries one host setting. */
export type ReadTheDocsSettingState = "supported" | "unsupported";

/** One setting the host configuration names. */
export interface ReadTheDocsSetting {
  /** The dotted key as the file writes it, such as `sphinx.configuration`. */
  readonly key: string;
  /** 1-based line of the key. */
  readonly line: number;
  readonly state: ReadTheDocsSettingState;
  /** Why the setting has no Mizzen equivalent; present exactly when `state` is `unsupported`. */
  readonly reason?: string;
}

/** One tool version the host pinned. */
export interface ReadTheDocsTool {
  /** `python`, `nodejs`, `ruby`, `rust`, or `golang`. */
  readonly tool: string;
  /** The version as written, such as `3.11` or `24`. */
  readonly version: string;
  /** 1-based line of the tool's key. */
  readonly line: number;
}

/** The Sphinx builder the host selects: `html` writes `.html` files, `dirhtml` writes folder URLs. */
export type ReadTheDocsBuilder = "html" | "dirhtml";

/** The parsed host configuration, one canonical document. */
export interface ReadTheDocsConfiguration {
  readonly version: 1;
  readonly format: "mizzen-readthedocs-config";
  /** The configuration file's path relative to the source root. */
  readonly file: string;
  /** Folder the Sphinx configuration lives in, relative to the source root, without a trailing slash; `""` at the root. */
  readonly docsRoot: string;
  readonly builder: ReadTheDocsBuilder;
  /** Every tool version the file pins, sorted by tool. */
  readonly tools: readonly ReadTheDocsTool[];
  /** Every setting the file names, in line order. */
  readonly settings: readonly ReadTheDocsSetting[];
}

/** What the parser found: the configuration, or every reason it refused the file. */
export interface ReadTheDocsConfigurationResult {
  readonly config?: ReadTheDocsConfiguration;
  readonly diagnostics: readonly Diagnostic[];
}
