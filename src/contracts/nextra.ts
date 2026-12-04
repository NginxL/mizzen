/**
 * A Nextra (Pages Router) site read as data: every page in the order its `_meta.json` files declare, the URL each side
 * serves it at, and how the import treats every MDX component. A component, expression, or `_meta` key with no Mizzen
 * equivalent is named with its position; nothing is guessed or dropped.
 */
import type { Diagnostic } from "./diagnostic.ts";

/** One source file the reader parses: its path relative to the source root and its exact text. */
export interface NextraSiteFile {
  /** Path relative to the source root, using `/` on every platform. */
  readonly path: string;
  readonly text: string;
}

/**
 * How the import treats a component the page writes. `converted` rewrote a common component into a Markdown directive,
 * `common` is a known Nextra component with no Markdown equivalent that stays as written, and `custom` is a component
 * the site defines itself, which only a person can replace.
 */
export type NextraComponentState = "converted" | "common" | "custom";

/** One component the page writes, at the line that opens it. */
export interface NextraComponent {
  /** The page that writes the component, relative to the source root. */
  readonly file: string;
  /** The tag name as written, such as `Callout` or `Hero`. */
  readonly name: string;
  /** 1-based line of the opening tag. */
  readonly line: number;
  readonly state: NextraComponentState;
  /** What a person still has to do; present exactly when `state` is not `converted`. */
  readonly reason?: string;
}

/** One page in the source's navigation order, with the URL each side serves it at. */
export interface NextraUrl {
  /** The page file, relative to the source root, such as `pages/guide/install.mdx`. */
  readonly source: string;
  /** The URL Nextra answers at, such as `/guide/install`. */
  readonly sourceUrl: string;
  /** The destination file in the generated project, ending in `.md`. */
  readonly destination: string;
  /** The URL the generated page answers at, such as `/guide/install/`. */
  readonly url: string;
  /** The title the page's `_meta.json` gives it, its first heading, or its file name. */
  readonly title: string;
}

/** One folder in the source's navigation order, with the title its parent `_meta.json` gives it. */
export interface NextraFolder {
  /** The folder path relative to the pages root, without a trailing slash, such as `reference`. */
  readonly path: string;
  /** The title its parent `_meta.json` gives it, or its name with separators as spaces. */
  readonly title: string;
}

/** The parsed site: the source's page order and every component that needs a person. */
export interface NextraSite {
  readonly version: 1;
  readonly format: "mizzen-nextra-site";
  /** The folder the pages live in, relative to the source root; version 1 reads `pages`. */
  readonly pagesRoot: string;
  /** Every page under the pages root, depth first, in the order `_meta.json` files and their fallbacks declare. */
  readonly navigation: readonly NextraUrl[];
  /** Every folder that holds a page, depth first, with the title its parent gives it. */
  readonly folders: readonly NextraFolder[];
  /** Every component the pages write, in page and line order. */
  readonly components: readonly NextraComponent[];
}

/** What the reader found: the site, or the reasons it refused the source. */
export interface NextraSiteResult {
  readonly site?: NextraSite;
  readonly diagnostics: readonly Diagnostic[];
}
