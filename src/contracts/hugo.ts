/**
 * A Hugo site's configuration and one page's conversion as data: every setting and front matter key with the line
 * that declares it and whether the import carries it, the taxonomies the configuration declares, and every shortcode
 * form a page holds. A key the import does not carry is named with its position; it is never silently mapped or
 * dropped.
 */
import type { Diagnostic } from "./diagnostic.ts";

/** Whether the import carries one configuration setting or front matter key. */
export type HugoSettingState = "supported" | "unsupported";

/** One setting in the configuration, or one front matter key on a page. */
export interface HugoSetting {
  /** The key as the source writes it. */
  readonly key: string;
  /** 1-based line of the key. */
  readonly line: number;
  readonly state: HugoSettingState;
  /** Why the key has no Mizzen equivalent; present exactly when `state` is `unsupported`. */
  readonly reason?: string;
}

/** One taxonomy the configuration declares. */
export interface HugoTaxonomy {
  /** The front matter key that lists a page's terms, such as `tags`. */
  readonly name: string;
  /** 1-based line of the singular key in the `taxonomies` table. */
  readonly line: number;
}

/** How a shortcode form moved: mapped to Markdown, or left as written for a person. */
export type HugoShortcodeState = "mapped" | "unmapped";

/** One shortcode form a page holds. */
export interface HugoShortcode {
  /** The shortcode name, without delimiters. */
  readonly name: string;
  /** 1-based line of the opening form. */
  readonly line: number;
  readonly state: HugoShortcodeState;
  /** Why the form needs a person; present exactly when `state` is `unmapped`. */
  readonly reason?: string;
}

/** The parsed Hugo configuration, one canonical document. */
export interface HugoConfiguration {
  readonly version: 1;
  readonly format: "mizzen-hugo-config";
  /** The configuration file's path relative to the source root. */
  readonly file: string;
  /** The site title; `""` when the file names none. */
  readonly title: string;
  /** The site's base path, normalized without a trailing slash; `""` at the root. */
  readonly base: string;
  /** The content folder relative to the source root, without a trailing slash. */
  readonly contentDir: string;
  /** The static folder relative to the source root, without a trailing slash. */
  readonly staticDir: string;
  /** Every taxonomy the file declares, in line order. */
  readonly taxonomies: readonly HugoTaxonomy[];
  /** Every top-level setting the file names, in line order. */
  readonly settings: readonly HugoSetting[];
}

/** What the parser found: the configuration, or every reason it refused the file. */
export interface HugoConfigurationResult {
  readonly config?: HugoConfiguration;
  readonly diagnostics: readonly Diagnostic[];
}

/** One converted page: its destination, text, front matter keys, shortcodes, and every finding. */
export interface HugoPage {
  /** Path relative to the source root. */
  readonly source: string;
  /** Destination path relative to the generated project, ending in `.md`. */
  readonly destination: string;
  /** The destination file's text. */
  readonly contents: string;
  /** Every front matter key the source names, in line order. */
  readonly frontMatter: readonly HugoSetting[];
  /** Every shortcode form the page holds, in line order. */
  readonly shortcodes: readonly HugoShortcode[];
  readonly diagnostics: readonly Diagnostic[];
}
