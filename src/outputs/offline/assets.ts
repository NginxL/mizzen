import { readFile } from "node:fs/promises";
import { posix, resolve, sep } from "node:path";
import type { Site } from "../../contracts/index.ts";
import type {
  OfflineExportAsset,
  OfflineExportFont,
  OfflineExportManifest,
  OfflineExportPage,
  OfflineExportProblem,
} from "../../contracts/output.ts";
import { digest } from "./canonical.ts";

/** A source file the manifest pages reference, and the family a font declares. */
interface Candidate {
  readonly path: string;
  readonly family?: string;
}

/** The font file extensions an export treats as fonts rather than images. */
const FONT_FILE = /\.(?:woff2?|ttf|otf)$/i;

/** Reads an attribute's value from one tag. */
function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\b${name}="([^"]*)"`, "i").exec(tag)?.[1];
}

/** Every URL a page's HTML references: media sources, posters, stylesheets, srcset entries, and CSS `url()` values. */
function references(html: string): readonly { readonly src: string; readonly family?: string }[] {
  const found: { src: string; family?: string }[] = [];
  for (const match of html.matchAll(/<(?:img|source)\b[^>]*>/gi)) {
    const src = attribute(match[0], "src");
    if (src !== undefined) found.push({ src });
    const srcset = attribute(match[0], "srcset");
    if (srcset !== undefined) {
      for (const entry of srcset.split(",")) {
        const src2 = entry.trim().split(/\s+/, 1)[0];
        if (src2 !== undefined && src2 !== "") found.push({ src: src2 });
      }
    }
  }
  for (const match of html.matchAll(/<video\b[^>]*>/gi)) {
    const poster = attribute(match[0], "poster");
    if (poster !== undefined) found.push({ src: poster });
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const href = attribute(match[0], "href");
    if (href !== undefined) found.push({ src: href });
  }
  for (const match of html.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    const block = match[1] ?? "";
    const family = /font-family:\s*['"]?([^;'"}]+)/i.exec(block)?.[1]?.trim();
    for (const url of block.matchAll(/url\(\s*['"]?([^)'"]+)['"]?\s*\)/gi)) {
      const src = url[1];
      if (src !== undefined) found.push({ src, ...(family === undefined ? {} : { family }) });
    }
  }
  for (const match of html.matchAll(/url\(\s*['"]?([^)'"]+)['"]?\s*\)/gi)) {
    const src = match[1];
    if (src !== undefined) found.push({ src });
  }
  return found;
}

/** True for a reference the export may embed: a local path, not an absolute URL, data URI, or fragment. */
function isLocal(src: string): boolean {
  const trimmed = src.trim();
  return trimmed !== "" && !trimmed.startsWith("//") && !trimmed.startsWith("#") && !/^[a-zA-Z][\w+.-]*:/.test(trimmed);
}

/**
 * The site-relative source path a page reference names, or undefined when it leaves the site. A root-absolute path is
 * read under the site `base`; a relative one is resolved against the page's own folder.
 */
export function assetSourcePath(src: string, pageUrl: string, base: string): string | undefined {
  let path = src.trim().replace(/[?#].*$/, "");
  if (!isLocal(path)) return undefined;
  if (path.startsWith("/")) {
    if (base !== "" && (path === base || path.startsWith(`${base}/`))) path = path.slice(base.length) || "/";
    return normalize(path.slice(1));
  }
  const folder = pageUrl.endsWith("/") ? pageUrl : pageUrl.slice(0, pageUrl.lastIndexOf("/") + 1);
  return normalize(folder + path);
}

/** A `/`-separated path inside the site, or undefined when `..` would leave it. */
function normalize(path: string): string | undefined {
  const normalized = posix.normalize(path).replace(/^\/+/, "");
  if (normalized === "" || normalized === "." || normalized.startsWith("../") || normalized === "..") return undefined;
  return normalized;
}

/** The bundle path of a file: its digest keeps two files with one name apart, and its name keeps it readable. */
export function bundlePathOf(path: string, sha256: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/[^A-Za-z0-9._-]/g, "-");
  return `assets/${sha256}-${name}`;
}

/** The resource bounds an export may set: files read in bounded batches and bytes it will carry. */
export interface AssetLimits {
  /** The largest single file, in bytes; a larger one is reported and left out. */
  readonly maxAssetBytes?: number;
  /** The most bytes all assets may add up to; a larger set is reported and never silently truncated. */
  readonly maxTotalBytes?: number;
  /** How many files are read at once; the same files are read in every run. */
  readonly batchSize?: number;
}

/** What an asset pass found: the embedded files, the manifest entries, and every reason one could not be embedded. */
export interface CollectedAssets {
  readonly assets: readonly OfflineExportAsset[];
  readonly fonts: readonly OfflineExportFont[];
  readonly files: readonly { readonly path: string; readonly contents: Uint8Array | string }[];
  readonly problems: readonly OfflineExportProblem[];
}

/**
 * Collects every local asset and font the manifest pages reference. Files are read only from the site root, never over
 * the network; each is pinned by its digest, and a `<path>.license` sidecar travels beside it when one is recorded.
 */
export async function collectAssets(
  site: Site,
  pages: readonly OfflineExportPage[],
  root: string,
  limits: AssetLimits = {},
): Promise<CollectedAssets> {
  const candidates = new Map<string, Candidate>();
  const byUrl = new Map(site.pages.map((page) => [page.url, page]));
  for (const entry of pages) {
    const page = byUrl.get(entry.url);
    if (page === undefined) continue;
    for (const reference of references(page.html)) {
      const path = assetSourcePath(reference.src, entry.url, site.config.base);
      if (path === undefined || candidates.has(path)) continue;
      candidates.set(path, { path, ...(reference.family === undefined ? {} : { family: reference.family }) });
    }
  }

  const assets: OfflineExportAsset[] = [];
  const fonts: OfflineExportFont[] = [];
  const files: { path: string; contents: Uint8Array | string }[] = [];
  const problems: OfflineExportProblem[] = [];
  const rootPath = resolve(root);
  const paths = [...candidates.keys()].sort();
  const batchSize = Math.max(1, limits.batchSize ?? 8);
  let total = 0;
  for (let at = 0; at < paths.length; at += batchSize) {
    const batch = paths.slice(at, at + batchSize);
    const read = await Promise.all(
      batch.map(async (path) => {
        const source = resolve(rootPath, path);
        if (!source.startsWith(rootPath + sep)) {
          return { path, problem: { code: "export.asset-outside-root", message: `Asset "${path}" is outside the site root.`, path } } as const;
        }
        try {
          return { path, source, bytes: await readFile(source) } as const;
        } catch {
          return { path, problem: { code: "export.asset-missing", message: `Asset "${path}" does not exist in the site.`, path } } as const;
        }
      }),
    );
    for (const entry of read) {
      if ("problem" in entry) {
        problems.push(entry.problem);
        continue;
      }
      const { path, source, bytes } = entry;
      if (limits.maxAssetBytes !== undefined && bytes.byteLength > limits.maxAssetBytes) {
        problems.push({
          code: "export.asset-budget",
          message: `Asset "${path}" is ${bytes.byteLength} bytes, over the ${limits.maxAssetBytes}-byte limit.`,
          path,
        });
        continue;
      }
      if (limits.maxTotalBytes !== undefined && total + bytes.byteLength > limits.maxTotalBytes) {
        problems.push({
          code: "export.asset-budget",
          message: `Assets exceed the ${limits.maxTotalBytes}-byte total limit at "${path}".`,
          path,
        });
        return { assets, fonts, files, problems };
      }
      total += bytes.byteLength;
      const sha256 = digest(bytes);
      const bundlePath = bundlePathOf(path, sha256);
      files.push({ path: bundlePath, contents: bytes });
      let license: string | undefined;
      try {
        license = (await readFile(`${source}.license`, "utf8")).replace(/\r\n?/g, "\n").trim();
      } catch {
        license = undefined;
      }
      if (license !== undefined && license !== "") files.push({ path: `${bundlePath}.license`, contents: `${license}\n` });
      const candidate = candidates.get(path)!;
      const asset: OfflineExportAsset = {
        path,
        bundlePath,
        sha256,
        bytes: bytes.byteLength,
        ...(license === undefined || license === "" ? {} : { license }),
      };
      if (FONT_FILE.test(path)) {
        const family = candidate.family ?? path.slice(path.lastIndexOf("/") + 1).replace(FONT_FILE, "");
        fonts.push({ ...asset, family });
      } else {
        assets.push(asset);
      }
    }
  }
  return { assets, fonts, files, problems };
}
