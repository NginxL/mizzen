import type { Page, Site } from "../../contracts/index.ts";
import type { OfflineExportManifest, OutputFile } from "../../contracts/output.ts";
import { oneLine } from "../reading-order.ts";
import { bundleLink, bundlePagePath, bundleBody } from "./links.ts";
import { escapeHtml, printableBody } from "./print.ts";

/** The stylesheet every bundle page shares. */
const STYLE = `body { font: 16px/1.6 system-ui, sans-serif; max-width: 46em; margin: 0 auto; padding: 1rem; color: #111; }
a { color: #0b5cad; }
nav ol { padding-left: 1.2em; }
nav a[aria-current="page"] { font-weight: bold; }
.skip { position: absolute; left: -999px; }
.skip:focus { left: 1rem; }
pre, code { font: 0.9em/1.5 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
table { border-collapse: collapse; }
th, td { border: 1px solid #999; padding: 0.2em 0.4em; }
img { max-width: 100%; height: auto; }
`;

/** The shared navigation: every exported page as a relative link from `fromPath`, with the current one marked. */
function navigation(manifest: OfflineExportManifest, base: string, fromPath: string, current?: string): string {
  const items = manifest.pages.map((page) => {
    const target = bundleLink(fromPath, bundlePagePath(page.url, base));
    const active = page.url === current ? ' aria-current="page"' : "";
    return `      <li><a href="${escapeHtml(target)}"${active}>${escapeHtml(oneLine(page.title))}</a></li>`;
  });
  return ['  <nav aria-label="Contents">', "    <ol>", ...items, "    </ol>", "  </nav>"].join("\n");
}

/** One bundle page, with a static header and contents that work without JavaScript. */
function pageDocument(
  site: Site,
  manifest: OfflineExportManifest,
  page: Page,
  path: string,
  body: string,
): string {
  const title = escapeHtml(oneLine(page.title));
  const home = escapeHtml(bundleLink(path, "index.html"));
  return [
    "<!DOCTYPE html>",
    `<html lang="${escapeHtml(page.lang)}" dir="${page.dir}">`,
    "  <head>",
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    `    <title>${title} - ${escapeHtml(oneLine(site.config.title))}</title>`,
    `    <link rel="stylesheet" href="${escapeHtml(bundleLink(path, "offline.css"))}">`,
    "  </head>",
    "  <body>",
    `    <a class="skip" href="#main">Skip to content</a>`,
    `    <header><a href="${home}">${escapeHtml(oneLine(site.config.title))}</a></header>`,
    navigation(manifest, site.config.base, path, page.url),
    `    <main id="main">`,
    `      <h1>${title}</h1>`,
    `      ${body}`,
    "    </main>",
    `    <footer>Version ${escapeHtml(manifest.metadata.version)}</footer>`,
    "  </body>",
    "</html>",
    "",
  ].join("\n");
}

/** The bundle index: the title, the description, and the static contents of every page. */
function indexDocument(site: Site, manifest: OfflineExportManifest): string {
  const description =
    manifest.metadata.description === undefined
      ? ""
      : `    <p>${escapeHtml(manifest.metadata.description)}</p>\n`;
  return [
    "<!DOCTYPE html>",
    `<html lang="${escapeHtml(manifest.metadata.lang)}" dir="${site.config.dir}">`,
    "  <head>",
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    `    <title>${escapeHtml(manifest.metadata.title)}</title>`,
    '    <link rel="stylesheet" href="offline.css">',
    "  </head>",
    "  <body>",
    `    <header><strong>${escapeHtml(manifest.metadata.title)}</strong></header>`,
    `    <main id="main">`,
    `      <h1>${escapeHtml(manifest.metadata.title)}</h1>`,
    ...(description === "" ? [] : [description.replace(/\n$/, "")]),
    navigation(manifest, site.config.base, "index.html"),
    "    </main>",
    `    <footer>Version ${escapeHtml(manifest.metadata.version)}</footer>`,
    "  </body>",
    "</html>",
    "",
  ].join("\n");
}

/**
 * Builds the offline HTML bundle: an index, one page per manifest entry at a stable path, the shared stylesheet, and
 * relative navigation between them. Every link is relative, so the folder opens from disk without a web server.
 */
export function bundleFiles(site: Site, manifest: OfflineExportManifest): OutputFile[] {
  const byUrl = new Map(site.pages.map((page) => [page.url, page]));
  const files: OutputFile[] = [
    { path: "index.html", contents: indexDocument(site, manifest) },
    { path: "offline.css", contents: STYLE },
  ];
  for (const entry of manifest.pages) {
    const page = byUrl.get(entry.url);
    if (page === undefined) continue;
    const path = bundlePagePath(entry.url, site.config.base);
    const body = bundleBody(printableBody(page.html), {
      fromUrl: entry.url,
      bundlePath: path,
      manifest,
      base: site.config.base,
    });
    files.push({ path, contents: pageDocument(site, manifest, page, path, body) });
  }
  return files;
}
