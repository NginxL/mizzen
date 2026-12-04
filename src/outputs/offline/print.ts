import type { Page, Site } from "../../contracts/index.ts";
import type { OfflineExportManifest } from "../../contracts/output.ts";
import { oneLine } from "../reading-order.ts";
import { printAnchor, printBody, printPageAnchor } from "./links.ts";

/** Escapes text for HTML content and attributes. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Elements whose content has no place in a printed document. */
const DROPPED = "script|style|noscript|template|form|select|textarea|button";

/** Rewrites one tag without its `on…` attributes, scanning characters so a quoted value never ends it. */
function withoutHandlers(tag: string): string {
  const closing = tag.startsWith("</");
  const inner = tag.replace(/^<\/?/, "").replace(/\/?>$/, "");
  const kept: string[] = [];
  let at = 0;
  while (at < inner.length) {
    while (at < inner.length && /\s/.test(inner[at]!)) at += 1;
    const start = at;
    let quote: string | undefined;
    while (at < inner.length) {
      const char = inner[at]!;
      if (quote !== undefined) {
        if (char === quote) quote = undefined;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (/\s/.test(char)) {
        break;
      }
      at += 1;
    }
    const attribute = inner.slice(start, at);
    if (attribute !== "" && !/^on[a-z]/i.test(attribute)) kept.push(attribute);
  }
  return `<${closing ? "/" : ""}${kept.join(" ")}${tag.endsWith("/>") ? "/>" : ">"}`;
}

/** The index of the `>` that ends a tag, ignoring one inside a quoted value. */
function tagEnd(html: string, open: number): number {
  let quote: string | undefined;
  for (let at = open + 1; at < html.length; at += 1) {
    const char = html[at]!;
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      return at;
    }
  }
  return -1;
}

/** Rewrites every tag of a fragment, so no event-handler attribute reaches a printed or bundled page. */
function stripHandlers(html: string): string {
  let text = "";
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    const close = open === -1 ? -1 : tagEnd(html, open);
    if (open === -1 || close === -1) {
      text += html.slice(at);
      break;
    }
    text += html.slice(at, open) + withoutHandlers(html.slice(open, close + 1));
    at = close + 1;
  }
  return text;
}

/** Removes interactive and non-printing elements, and turns embedded media into a link a printed page can carry. */
export function printableBody(html: string): string {
  return stripHandlers(
    html
    .replace(new RegExp(`<(${DROPPED})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, "gi"), "")
    .replace(new RegExp(`<(${DROPPED})\\b[^>]*\\/>`, "gi"), "")
    .replace(/<input\b[^>]*>/gi, "")
    .replace(/<(iframe|video|audio)\b[^>]*\bsrc="([^"]*)"[^>]*>[\s\S]*?<\/\1>/gi, (_match, kind: string, src: string) =>
      `<p class="export-media">${kind === "iframe" ? "Frame" : "Media"}: <a href="${escapeHtml(src)}">${escapeHtml(src)}</a></p>`,
    )
    .replace(/<(iframe|video|audio)\b[^>]*\bsrc="([^"]*)"[^>]*\/?>/gi, (_match, kind: string, src: string) =>
      `<p class="export-media">${kind === "iframe" ? "Frame" : "Media"}: <a href="${escapeHtml(src)}">${escapeHtml(src)}</a></p>`,
    ),
  );
}

/** The table of contents: one entry per exported page and its listed headings, in the declared reading order. */
export function tableOfContents(manifest: OfflineExportManifest): string {
  const lines: string[] = ['  <nav class="export-toc" aria-label="Contents">', "    <h2>Contents</h2>", "    <ol>"];
  let insidePage = false;
  let pageIndex = 0;
  for (const bookmark of manifest.bookmarks) {
    if (bookmark.level === 0) {
      if (insidePage) lines.push("      </ol></li>");
      pageIndex = Number(bookmark.anchor.replace(/^doc-/, "")) - 1;
      lines.push(`      <li><a href="#${escapeHtml(bookmark.anchor)}">${escapeHtml(oneLine(bookmark.title))}</a>`);
      lines.push("      <ol>");
      insidePage = true;
    } else {
      lines.push(
        `        <li><a href="#${escapeHtml(printAnchor(pageIndex, bookmark.anchor))}">${escapeHtml(oneLine(bookmark.title))}</a></li>`,
      );
    }
  }
  if (insidePage) lines.push("      </ol></li>");
  lines.push("    </ol>", "  </nav>");
  return lines.join("\n");
}

/** The print stylesheet: readable type, logical page breaks, and the printed destination of an external link. */
const STYLE = `
  @page { margin: 20mm; }
  body { font: 11pt/1.55 Georgia, "Times New Roman", serif; color: #111; max-width: 46em; margin: 0 auto; }
  h1, h2, h3 { line-height: 1.2; page-break-after: avoid; }
  h1 { font-size: 22pt; }
  h2 { font-size: 16pt; }
  a { color: inherit; }
  a[href^="http"]::after { content: " (" attr(href) ")"; font-size: 9pt; }
  pre, code { font: 9.5pt/1.4 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
  pre { border-left: 3px solid #999; padding-left: 0.75em; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #999; padding: 0.2em 0.4em; text-align: left; }
  img { max-width: 100%; height: auto; }
  .export-title-page { page-break-after: always; }
  .export-title-page h1 { margin-bottom: 0.2em; }
  .export-toc { page-break-after: always; }
  .export-toc ol { padding-left: 1.4em; }
  .export-page { page-break-before: always; }
  .export-page:first-of-type { page-break-before: auto; }
  .export-media { border-left: 3px solid #999; padding-left: 0.75em; }
`;

/**
 * Builds the print-ready HTML document from the ordered manifest pages: a title page, a table of contents, and one
 * section per page in the declared order. Each section starts a printed page, controls are replaced with printable
 * text, and the document carries the derived title, language, and version instead of the theme's chrome.
 */
export function printDocument(site: Site, manifest: OfflineExportManifest, pages: ReadonlyMap<string, Page>): string {
  const title = escapeHtml(manifest.metadata.title);
  const sections = manifest.pages.map((entry, index) => {
    const page = pages.get(entry.url);
    const body =
      page === undefined
        ? ""
        : printBody(printableBody(page.html), {
            fromUrl: entry.url,
            pageIndex: index,
            manifest,
            base: site.config.base,
          });
    return [
      `  <section class="export-page" id="${printPageAnchor(index)}" data-url="${escapeHtml(entry.url)}">`,
      `    <h1 class="export-page-title">${escapeHtml(oneLine(entry.title))}</h1>`,
      `    ${body}`,
      "  </section>",
    ].join("\n");
  });
  const description =
    manifest.metadata.description === undefined
      ? ""
      : `\n  <p class="export-description">${escapeHtml(manifest.metadata.description)}</p>`;
  return [
    "<!DOCTYPE html>",
    `<html lang="${escapeHtml(manifest.metadata.lang)}" dir="${site.config.dir}">`,
    "  <head>",
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    `    <title>${title}</title>`,
    `    <meta name="generator" content="mizzen ${escapeHtml(manifest.metadata.version)}">`,
    `    <meta name="mizzen-version" content="${escapeHtml(manifest.metadata.version)}">`,
    ...(manifest.metadata.description === undefined
      ? []
      : [`    <meta name="description" content="${escapeHtml(manifest.metadata.description)}">`]),
    `    <style>${STYLE}  </style>`,
    "  </head>",
    "  <body>",
    '  <header class="export-title-page">',
    `    <h1>${title}</h1>${description}`,
    `    <p class="export-meta">Version ${escapeHtml(manifest.metadata.version)} · ${manifest.pages.length} pages</p>`,
    "  </header>",
    tableOfContents(manifest),
    ...sections,
    "  </body>",
    "</html>",
    "",
  ].join("\n");
}
