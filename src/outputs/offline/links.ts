import type { OfflineExportManifest } from "../../contracts/output.ts";
import { posix } from "node:path";
import { assetSourcePath } from "./assets.ts";

/** Where an internal link points inside the export. */
export interface InternalTarget {
  /** Index of the target page in the manifest. */
  readonly page: number;
  /** The target heading's id inside that page, when the link names one. */
  readonly anchor?: string;
}

/** True for a link that leaves the document. */
export function isExternal(href: string): boolean {
  return /^[a-zA-Z][\w+.-]*:/.test(href) || href.startsWith("//");
}

/** The site path of an internal URL, without `base`, query, or hash. */
function sitePath(url: string, base: string): string {
  const path = url.replace(/[?#].*$/, "").replace(/\/+$/, "") || "/";
  return base !== "" && (path === base || path.startsWith(`${base}/`)) ? path.slice(base.length) || "/" : path;
}

/**
 * Resolves an internal `href` from a page to the manifest page and heading it addresses. Returns undefined for an
 * external URL and for a local path that names no exported page.
 */
export function internalTarget(
  href: string,
  fromUrl: string,
  manifest: OfflineExportManifest,
  base: string,
): InternalTarget | undefined {
  if (isExternal(href) || href.trim() === "") return undefined;
  const resolved = new URL(href, `https://export.invalid${fromUrl}`);
  const path = sitePath(resolved.pathname, base);
  const index = manifest.pages.findIndex((page) => sitePath(page.url, base) === path);
  if (index === -1) return undefined;
  const anchor = resolved.hash === "" ? undefined : decodeURIComponent(resolved.hash.slice(1));
  return { page: index, ...(anchor === undefined || anchor === "" ? {} : { anchor }) };
}

/** The anchor a print document gives an element of an exported page: every id is page-scoped. */
export function printAnchor(pageIndex: number, id: string): string {
  return `doc-${pageIndex + 1}--${id}`;
}

/** The anchor of a page's own section in the print document. */
export function printPageAnchor(pageIndex: number): string {
  return `doc-${pageIndex + 1}`;
}

/** The bundle path of an exported page: a stable `pages/…/index.html` that two exports share. */
export function bundlePagePath(url: string, base: string): string {
  const path = sitePath(url, base);
  const segments = path.split("/").filter((segment) => segment !== "");
  return segments.length === 0 ? "pages/index.html" : `pages/${segments.join("/")}/index.html`;
}

/** A link to `target` from the bundle file at `fromPath`. */
export function bundleLink(fromPath: string, targetPath: string): string {
  const from = posix.dirname(fromPath);
  const relative = posix.relative(from, targetPath);
  return relative === "" ? posix.basename(targetPath) : relative;
}

/** Every local asset path and the bundle path its bytes live at. */
export function assetPaths(manifest: OfflineExportManifest): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const asset of [...manifest.assets, ...manifest.fonts]) map.set(asset.path, asset.bundlePath);
  return map;
}

/** A page's href rewritten for print: page links become section anchors, external links keep their destination. */
function printHref(href: string, fromUrl: string, pageIndex: number, manifest: OfflineExportManifest, base: string): string {
  if (isExternal(href)) return href;
  if (href.startsWith("#")) return `#${printAnchor(pageIndex, href.slice(1))}`;
  const target = internalTarget(href, fromUrl, manifest, base);
  if (target === undefined) return href;
  return target.anchor === undefined
    ? `#${printPageAnchor(target.page)}`
    : `#${printAnchor(target.page, target.anchor)}`;
}

/** Rewrites one page's links and asset references for the print document. */
export function printBody(
  html: string,
  options: {
    readonly fromUrl: string;
    readonly pageIndex: number;
    readonly manifest: OfflineExportManifest;
    readonly base: string;
  },
): string {
  const assets = assetPaths(options.manifest);
  const asset = (value: string): string => {
    const path = assetSourcePath(value, options.fromUrl, options.base);
    return path === undefined ? value : (assets.get(path) ?? value);
  };
  return html
    .replace(/\bid="([^"]*)"/g, (_match, id: string) => `id="${printAnchor(options.pageIndex, id)}"`)
    .replace(/<a\b([^>]*?)\bhref="([^"]*)"([^>]*)>/gi, (_match, before: string, href: string, after: string) => {
      const external = isExternal(href);
      const rewritten = printHref(href, options.fromUrl, options.pageIndex, options.manifest, options.base);
      const className = external && !/\bclass="/.test(before + after) ? ' class="export-external"' : "";
      return `<a${before}href="${rewritten}"${after}${className}>`;
    })
    .replace(/\b(src|poster)="([^"]*)"/gi, (_match, name: string, value: string) => `${name}="${asset(value)}"`)
    .replace(/\bsrcset="([^"]*)"/gi, (_match, value: string) => {
      const entries = value.split(",").map((entry) => {
        const [src, ...descriptor] = entry.trim().split(/\s+/);
        return [src === undefined ? "" : asset(src), ...descriptor].join(" ");
      });
      return `srcset="${entries.join(", ")}"`;
    });
}

/** Rewrites one page's links for an offline bundle page at `bundlePath`. */
export function bundleBody(
  html: string,
  options: {
    readonly fromUrl: string;
    readonly bundlePath: string;
    readonly manifest: OfflineExportManifest;
    readonly base: string;
  },
): string {
  const assets = assetPaths(options.manifest);
  const asset = (value: string): string => {
    const path = assetSourcePath(value, options.fromUrl, options.base);
    const bundled = path === undefined ? undefined : assets.get(path);
    return bundled === undefined ? value : bundleLink(options.bundlePath, bundled);
  };
  return html
    .replace(/<a\b([^>]*?)\bhref="([^"]*)"([^>]*)>/gi, (_match, before: string, href: string, after: string) => {
      if (href.startsWith("#")) return `<a${before}href="${href}"${after}>`;
      if (isExternal(href)) {
        const rel = /\brel="/.test(before + after) ? "" : ' rel="noopener"';
        const className = /\bclass="/.test(before + after) ? "" : ' class="export-external"';
        return `<a${before}href="${href}"${after}${className}${rel}>`;
      }
      const target = internalTarget(href, options.fromUrl, options.manifest, options.base);
      if (target === undefined) return `<a${before}href="${href}"${after}>`;
      const path = bundlePagePath(options.manifest.pages[target.page]!.url, options.base);
      const hash = target.anchor === undefined ? "" : `#${target.anchor}`;
      return `<a${before}href="${bundleLink(options.bundlePath, path)}${hash}"${after}>`;
    })
    .replace(/\b(src|poster)="([^"]*)"/gi, (_match, name: string, value: string) => `${name}="${asset(value)}"`)
    .replace(/\bsrcset="([^"]*)"/gi, (_match, value: string) => {
      const entries = value.split(",").map((entry) => {
        const [src, ...descriptor] = entry.trim().split(/\s+/);
        return [src === undefined ? "" : asset(src), ...descriptor].join(" ");
      });
      return `srcset="${entries.join(", ")}"`;
    });
}

/** The bundle path of an arbitrary local reference, for a bundle page or the index. */
export function bundledAsset(value: string, manifest: OfflineExportManifest): string | undefined {
  const path = assetSourcePath(value, "/", "");
  return path === undefined ? undefined : assetPaths(manifest).get(path);
}
