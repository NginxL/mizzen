import type { Page, Site } from "../../contracts/index.ts";
import type {
  OfflineExportAsset,
  OfflineExportBookmark,
  OfflineExportFont,
  OfflineExportFormat,
  OfflineExportManifest,
  OfflineExportMetadata,
  OfflineExportPage,
  OfflineExportScope,
} from "../../contracts/output.ts";
import { version as engineVersion } from "../../index.ts";
import { visibleTo } from "../../permissions/visibility.ts";
import { oneLine, readingOrder } from "../reading-order.ts";
import { digest } from "./canonical.ts";

/** The formats an export can write, in the order a manifest names them. */
export const FORMATS: readonly OfflineExportFormat[] = ["pdf", "html"];

/** The explicit selection an export is asked for. */
export interface OfflineExportOptions {
  /** Audiences the export may contain; pages the audience cannot read are left out. */
  readonly audience?: readonly string[];
  /** The one page language to export; absent exports every language the site built. */
  readonly locale?: string;
  /** The reference date the build used, pinned in the manifest when the caller knows one. */
  readonly asOf?: string;
  /** The formats to write; defaults to both. */
  readonly formats?: readonly OfflineExportFormat[];
  /** The engine version to pin; defaults to the running engine. */
  readonly version?: string;
}

/** True when `page` is inside the selection's audience and locale. */
function selected(page: Page, audience: readonly string[], locale: string | undefined): boolean {
  if (locale !== undefined && page.lang !== locale) return false;
  return visibleTo(page.visibility, audience);
}

/** The metadata every export derives from the site and the engine, never from the clock or a local path. */
export function exportMetadata(site: Site, scopeVersion: string, locale: string): OfflineExportMetadata {
  const description = site.config.description === undefined ? "" : oneLine(site.config.description);
  return {
    title: oneLine(site.config.title),
    lang: locale,
    version: scopeVersion,
    ...(description === "" ? {} : { description }),
  };
}

/**
 * The document outline: each exported page at level 0, then the headings the page's table-of-contents setting lists,
 * in document order. The anchors are the ids the print document gives the page section and each heading.
 */
export function exportBookmarks(site: Site, pages: readonly OfflineExportPage[]): OfflineExportBookmark[] {
  const byUrl = new Map(site.pages.map((page) => [page.url, page]));
  const bookmarks: OfflineExportBookmark[] = [];
  pages.forEach((entry, index) => {
    bookmarks.push({ level: 0, title: entry.title, url: entry.url, anchor: `doc-${index + 1}` });
    const page = byUrl.get(entry.url);
    if (page === undefined || page.toc === false) return;
    const toc = page.toc ?? { min: 2, max: 3 };
    for (const heading of page.headings) {
      if (heading.toc === false) continue;
      if (heading.depth < toc.min || heading.depth > toc.max) continue;
      bookmarks.push({ level: heading.depth - 1, title: oneLine(heading.text), url: entry.url, anchor: heading.id });
    }
  });
  return bookmarks;
}

/** The manifest's fields before its own snapshot hash is computed. */
export type ManifestBody = Omit<OfflineExportManifest, "snapshot">;

/** Adds the snapshot hash to a manifest body. */
export function sealManifest(body: ManifestBody): OfflineExportManifest {
  return { ...body, snapshot: digest(body) };
}

/** The pages the export contains: the ordered doc pages inside the audience and locale, each pinned by its hash. */
export function exportPages(site: Site, audience: readonly string[], locale: string | undefined): OfflineExportPage[] {
  return readingOrder(site)
    .filter((page) => selected(page, audience, locale))
    .map((page) => ({
      url: page.url,
      source: page.source.file,
      title: oneLine(page.title),
      lang: page.lang,
      hash: digest(page.markdown),
    }));
}

/**
 * Builds the snapshot-bound manifest of one export: the audience, locale, engine version, formats, pages, and derived
 * metadata it was asked for. The manifest contains nothing outside that scope, and its `snapshot` pins every field.
 */
export function exportManifest(site: Site, options: OfflineExportOptions = {}): OfflineExportManifest {
  const audience = [...(options.audience ?? site.access?.audience ?? [])].sort();
  const locale = options.locale ?? site.config.lang;
  const scopeVersion = options.version ?? engineVersion;
  const requested = options.formats ?? FORMATS;
  const formats = FORMATS.filter((format) => requested.includes(format));
  const scope: OfflineExportScope = {
    audience,
    locale,
    version: scopeVersion,
    formats,
    ...(options.asOf === undefined ? {} : { asOf: options.asOf }),
  };
  const pages = exportPages(site, audience, locale);
  const body: ManifestBody = {
    version: 1,
    scope,
    metadata: exportMetadata(site, scopeVersion, locale),
    pages,
    bookmarks: exportBookmarks(site, pages),
    assets: [],
    fonts: [],
  };
  return sealManifest(body);
}

/** The file name a bundle writes the manifest under. */
export const MANIFEST_FILE = "offline-export.json";

/** The manifest as the one file a bundle writes: pretty JSON with LF line endings, sorted by construction. */
export function manifestFile(site: Site, options: OfflineExportOptions = {}): { path: string; contents: string } {
  return { path: MANIFEST_FILE, contents: `${JSON.stringify(exportManifest(site, options), null, 2)}\n` };
}
