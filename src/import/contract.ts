import type { Diagnostic, SourcePos } from "../contracts/index.ts";

/** How the migration uses an input file. */
export type ImportFileKind = "content" | "config" | "asset" | "unsupported";

/** How faithfully a block of an input file was migrated. */
export type ImportAccuracy = "full" | "approximate" | "manual";

/** The URLs the generated pages answer at: pretty (`/a/`) or files (`/a.html`). */
export type ImportUrls = "pretty" | "files";

/** One input file and the importer's decision about it. */
export interface ImportFile {
  /** Path relative to the source root, using `/` on every platform. */
  readonly path: string;
  readonly kind: ImportFileKind;
  /** Why the file has no destination; required for `unsupported`, optional for content held back. */
  readonly reason?: string;
}

/** A source project as an importer reads it. */
export interface ImportSource {
  /** Absolute path of the source folder. */
  readonly root: string;
  /** Every regular file under the root, relative, `/`-separated, in code-point order. */
  readonly files: readonly string[];
  /** Reads one file as UTF-8. */
  read(path: string): string;
  /** Reads one file as bytes, for an asset that must be copied unchanged. */
  bytes(path: string): Uint8Array;
}

/** One block of an input file and how far the conversion carried it. */
export interface ImportBlock {
  /** 1-based line in the input file. */
  readonly line: number;
  readonly status: ImportAccuracy;
  /** What a person still has to do, or what changed approximately. */
  readonly note?: string;
}

/** One converted page: the complete text of its destination file. */
export interface ImportedPage {
  /** Path relative to the source root. */
  readonly source: string;
  /** Destination path relative to the generated project, ending in `.md` or `.mdx`. */
  readonly destination: string;
  /** The destination file's text, front matter included. */
  readonly contents: string;
  /**
   * The site-root URL the source answered at, base included. An importer that cannot derive the URL from the
   * destination sets it; when absent the shared command derives a pretty or file URL from the destination.
   */
  readonly url?: string;
  /** The page's blocks, when the importer needs to report more than the whole page. */
  readonly blocks?: readonly ImportBlock[];
  /** Assets decoded from this page's source, rather than copied from separate source files. */
  readonly generatedAssets?: readonly GeneratedImportAsset[];
  /** Generated Markdown lines whose origin is a structured value rather than a Markdown source line. */
  readonly sourceRanges?: readonly { readonly firstLine: number; readonly lastLine: number; readonly pos: SourcePos }[];
}

export interface GeneratedImportAsset {
  readonly destination: string;
  readonly contents: Uint8Array;
}

/** One input file copied to the generated project unchanged. */
export interface ImportedAsset {
  readonly source: string;
  readonly destination: string;
}

/** The generated site config. */
export interface ImportedConfig {
  /** The input file it came from, when it was converted rather than generated. */
  readonly source?: string;
  readonly contents: string;
}

/** One extra generated text file, such as a merged `_data/<collection>.yml` file. */
export interface ImportedOutput {
  readonly destination: string;
  readonly contents: string;
}

/** Everything one importer returns for one source project. */
export interface ImportOutcome {
  /** Every input file the importer read, with its kind. */
  readonly files: readonly ImportFile[];
  readonly pages: readonly ImportedPage[];
  readonly assets: readonly ImportedAsset[];
  readonly config: ImportedConfig;
  /** The source site's base path, when it has one, so mapped URLs carry it. */
  readonly base?: string;
  /** The source path that site-root (`/…`) links resolve from, with a trailing `/`; absent at the source root. */
  readonly contentRoot?: string;
  /** The generated navigation, when the source declared one. */
  readonly navigation?: ImportedConfig;
  /** Extra generated text files written alongside pages and config. */
  readonly outputs?: readonly ImportedOutput[];
  /** The URLs the generated pages answer at; `pretty` when the source has no other mode. */
  readonly urls?: ImportUrls;
  readonly diagnostics: readonly Diagnostic[];
}

/** The contract every importer implements. */
export interface Importer {
  /** The name `mizzen import <name>` selects. */
  readonly name: string;
  /** One line that describes the source it reads. */
  readonly description: string;
  /**
   * Reads the source project and returns every file it classified plus the converted content. The shared command
   * completes missing files, builds the mapping, rewrites links, and reports accuracy, so an importer only converts.
   */
  import(source: ImportSource): ImportOutcome | Promise<ImportOutcome>;
}

/**
 * A locked external export: `bundle.json` names every page, block, asset, link, permission, and content hash, and the
 * pages and assets beside it are the pinned bytes. `mizzen import <format>` reads only this folder, never the network.
 */
export type ExternalFormat = "notion" | "confluence" | "gitbook" | "readme";

/** Who may read a source page or asset: everyone, nobody, or the named audiences. */
export interface ExternalPermission {
  /** `public`, `private`, or one or more audience names. An unrecognized value is never public. */
  readonly visibility?: string | readonly string[];
  /** Audience names, used when `visibility` is absent. */
  readonly audience?: readonly string[];
}

/** One block the exporter met, and whether it carried the block's meaning into the page. */
export interface ExternalBlock {
  /** 1-based line in the pinned page file. */
  readonly line: number;
  /** The source kind, such as `paragraph`, `macro`, or `synced_block`. */
  readonly type: string;
  /** False when the block needs a person; absent means the page text carries it. */
  readonly supported?: boolean;
  /** The macro's name, for a Confluence macro block. */
  readonly name?: string;
  /** What a person still has to do, or why the block is unresolved. */
  readonly note?: string;
}

/** One pinned page: its Markdown file, title, placement, permissions, and block inventory. */
export interface ExternalPage {
  /** Page file relative to the bundle root, using `/`, ending in `.md`. */
  readonly path: string;
  readonly title: string;
  /** Destination in the generated project; defaults to `path`. */
  readonly destination?: string;
  /** Parent page path or section title, for the generated navigation. */
  readonly parent?: string;
  /** Category or space name, for the generated navigation when `parent` is absent. */
  readonly category?: string;
  readonly permissions?: ExternalPermission;
  /** The source blocks, for a page whose export lost or approximated one. */
  readonly blocks?: readonly ExternalBlock[];
}

/** One pinned asset, copied under a name derived from its digest. */
export interface ExternalAsset {
  readonly path: string;
  /** What the source used it for; informational in the report. */
  readonly kind?: "image" | "download" | "embed" | "file";
  readonly permissions?: ExternalPermission;
}

/** One internal link the export held, for a link inventory that survives the migration. */
export interface ExternalLink {
  /** The page that writes the link. */
  readonly from: string;
  /** The page it names, or an external URL. */
  readonly to: string;
  readonly anchor?: string;
  readonly text?: string;
}

/** One old source path that must keep answering after the migration. */
export interface ExternalRedirect {
  /** The old address, relative to the site root. */
  readonly from: string;
  /** The page path it now answers at. */
  readonly to: string;
}

/** One source variant, such as GitBook's space variant, whose meaning Mizzen cannot carry. */
export interface ExternalVariant {
  readonly name: string;
  readonly parent?: string;
  /** Pages the variant holds; the pages are still imported once. */
  readonly pages?: readonly string[];
  readonly note?: string;
}

/** One API operation the export declares. */
export interface ExternalOperation {
  readonly id: string;
  /** The page that should document the operation. */
  readonly page?: string;
  /** False when the export names the operation but carries no definition. */
  readonly present?: boolean;
}

/** The `bundle.json` document at the root of a locked external export. */
export interface ExternalBundle {
  /** The manifest format version; a reader that does not know it must not guess. */
  readonly version: number;
  readonly format: ExternalFormat;
  readonly title: string;
  readonly url?: string;
  /** Permissions for pages and assets that declare none. */
  readonly permissions?: ExternalPermission;
  readonly pages: readonly ExternalPage[];
  readonly assets?: readonly ExternalAsset[];
  readonly links?: readonly ExternalLink[];
  readonly redirects?: readonly ExternalRedirect[];
  readonly variants?: readonly ExternalVariant[];
  readonly operations?: readonly ExternalOperation[];
  /** SHA-256 of every pinned page and asset file, keyed by its path. */
  readonly hashes: Readonly<Record<string, string>>;
}
