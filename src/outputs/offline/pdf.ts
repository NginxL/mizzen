import type { OfflineExportBookmark, OfflineExportManifest } from "../../contracts/output.ts";

/** The renderer identity a PDF receipt records, so a repeat can choose the same one. */
export const PDF_RENDERER = "mizzen-pdf/1";

/** Page geometry and type: A4 at 72 points, the two core Helvetica faces, and one text size per block. */
const WIDTH = 595;
const HEIGHT = 842;
const MARGIN = 50;
const USABLE = WIDTH - MARGIN * 2;
const SIZES = { title: 20, h2: 15, h3: 12, body: 11, code: 9 } as const;

/** One block of printable text, before wrapping. */
interface Block {
  readonly kind: keyof typeof SIZES;
  readonly text: string;
  readonly anchor?: string;
  readonly links: readonly { readonly text: string; readonly href: string }[];
}

/** One PDF page being laid out. */
interface LayoutPage {
  readonly lines: string[];
  readonly annots: { readonly rect: readonly [number, number, number, number]; readonly action: string }[];
  y: number;
}

/** One parsed page section of the print document. */
interface Section {
  readonly anchor: string;
  readonly blocks: readonly Block[];
}

/** The text of an HTML fragment, scanning characters so no tag marker survives. */
function stripTags(html: string): string {
  let text = "";
  let inTag = false;
  for (const char of html) {
    if (inTag) {
      if (char === ">") inTag = false;
    } else if (char === "<") {
      inTag = true;
    } else {
      text += char;
    }
  }
  return text;
}

/** Decodes the HTML entities the print document writes into text a PDF can carry. */
function plainText(html: string): string {
  return stripTags(html)
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** The anchors a print section carries, and its blocks in document order. */
function sectionOf(html: string, anchor: string): Section {
  const blocks: Block[] = [];
  for (const match of html.matchAll(/<(h2|h3|p|li|pre)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const tag = (match[1] ?? "").toLowerCase();
    const attrs = match[2] ?? "";
    const inner = match[3] ?? "";
    if (tag === "h2" && /export-toc/.test(attrs)) continue;
    const text = plainText(inner);
    if (text === "") continue;
    const links = [...inner.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi)].map((link) => ({
      text: plainText(link[2] ?? ""),
      href: link[1] ?? "",
    }));
    const kind: Block["kind"] = tag === "h2" ? "h2" : tag === "h3" ? "h3" : tag === "pre" ? "code" : "body";
    const id = /\bid="([^"]*)"/i.exec(attrs)?.[1];
    blocks.push({ kind, text, links, ...(id === undefined ? {} : { anchor: id }) });
  }
  return { anchor, blocks };
}

/** The page sections of a print document, in its order. */
function sectionsOf(printHtml: string): Section[] {
  const sections: Section[] = [];
  for (const match of printHtml.matchAll(/<section class="export-page" id="([^"]+)"[^>]*>([\s\S]*?)<\/section>/gi)) {
    const inner = match[2] ?? "";
    const title = /<h1 class="export-page-title">([\s\S]*?)<\/h1>/i.exec(inner);
    const blocks: Block[] = title === null ? [] : [{ kind: "title", text: plainText(title[1] ?? ""), links: [] }];
    blocks.push(...sectionOf(inner.replace(/<h1 class="export-page-title">[\s\S]*?<\/h1>/i, ""), match[1] ?? "").blocks);
    sections.push({ anchor: match[1] ?? "", blocks });
  }
  return sections;
}

/** Wraps text to the usable width at a character budget the core font fits. */
function wrap(text: string, size: number): string[] {
  const max = Math.max(20, Math.floor(USABLE / (size * 0.52)));
  const words = text.split(" ").filter((word) => word !== "");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line === "" ? word : `${line} ${word}`;
    if (candidate.length <= max) {
      line = candidate;
      continue;
    }
    if (line !== "") lines.push(line);
    if (word.length <= max) {
      line = word;
    } else {
      for (let at = 0; at < word.length; at += max) lines.push(word.slice(at, at + max));
      line = "";
    }
  }
  if (line !== "") lines.push(line);
  return lines.length === 0 ? [""] : lines;
}

/** Escapes a string for a PDF literal string. */
function pdfString(text: string): string {
  return text.replace(/[^\x20-\x7E\u00a0-\u00ff]/g, "?").replace(/([\\()])/g, "\\$1");
}

/** Escapes an anchor into a PDF name. */
function pdfName(anchor: string): string {
  return anchor.replace(/[^A-Za-z0-9_.-]/g, (char) => `#${char.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

/** The named destination a link to `href` resolves to, or undefined when it leaves the document. */
function destinationOf(href: string, manifest: OfflineExportManifest, base: string): { readonly dest?: string; readonly uri?: string } {
  if (href.startsWith("#")) return { dest: pdfName(href.slice(1)) };
  if (/^[a-zA-Z][\w+.-]*:/.test(href) || href.startsWith("//")) return { uri: href };
  const url = href.replace(/[?#].*$/, "").replace(/\/+$/, "") || "/";
  const plain = base !== "" && url.startsWith(base) ? url.slice(base.length) || "/" : url;
  const index = manifest.pages.findIndex((page) => page.url.replace(/\/+$/, "") === plain);
  if (index === -1) return { uri: href };
  const hash = href.includes("#") ? href.slice(href.indexOf("#") + 1) : "";
  return { dest: pdfName(hash === "" ? `doc-${index + 1}` : `doc-${index + 1}--${hash}`) };
}

/** The character budget one wrapped line holds at a font size. */
function lineBudget(size: number): number {
  return Math.max(20, Math.floor(USABLE / (size * 0.52)));
}

/** Lays out every text block into pages, recording the y of each anchor and every link annotation. */
function layout(manifest: OfflineExportManifest, printHtml: string, base: string): {
  readonly pages: LayoutPage[];
  readonly anchors: Map<string, { readonly page: number; readonly y: number }>;
} {
  const pages: LayoutPage[] = [];
  const anchors = new Map<string, { page: number; y: number }>();
  const newPage = (): LayoutPage => {
    const page: LayoutPage = { lines: [], annots: [], y: HEIGHT - MARGIN };
    pages.push(page);
    return page;
  };
  const emit = (value: string, size: number, bold: boolean, anchor?: string): { readonly page: number; readonly y: number } => {
    let page = pages[pages.length - 1];
    if (page === undefined || page.y - size * 1.4 < MARGIN) page = newPage();
    const y = page.y;
    if (anchor !== undefined) anchors.set(anchor, { page: pages.length - 1, y });
    page.lines.push(`BT /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${MARGIN} ${Math.round(y)} Tm (${pdfString(value)}) Tj ET`);
    page.y -= size * 1.4;
    return { page: pages.length - 1, y };
  };

  const titlePage = newPage();
  titlePage.lines.push(`BT /F2 24 Tf 1 0 0 1 ${MARGIN} ${HEIGHT - 160} Tm (${pdfString(manifest.metadata.title)}) Tj ET`);
  if (manifest.metadata.description !== undefined) {
    titlePage.lines.push(`BT /F1 12 Tf 1 0 0 1 ${MARGIN} ${HEIGHT - 200} Tm (${pdfString(manifest.metadata.description)}) Tj ET`);
  }
  titlePage.lines.push(`BT /F1 11 Tf 1 0 0 1 ${MARGIN} ${HEIGHT - 240} Tm (Version ${pdfString(manifest.metadata.version)} - ${manifest.pages.length} pages) Tj ET`);
  titlePage.y = HEIGHT - 300;

  newPage();
  emit("Contents", SIZES.title, true);
  for (const page of manifest.pages) emit(page.title, SIZES.body, false);

  const sections = sectionsOf(printHtml);
  for (const section of sections) {
    newPage();
    anchors.set(section.anchor, { page: pages.length - 1, y: pages[pages.length - 1]!.y });
    for (const block of section.blocks) {
      const size = SIZES[block.kind];
      const bold = block.kind === "title" || block.kind === "h2" || block.kind === "h3";
      const lines = wrap(block.text, size);
      const budget = lineBudget(size);
      const positions: { readonly page: number; readonly y: number }[] = [];
      for (const [at, line] of lines.entries()) {
        positions.push(emit(line, size, bold, at === 0 ? block.anchor : undefined));
      }
      for (const link of block.links) {
        const offset = block.text.indexOf(link.text);
        if (offset === -1 || link.text === "") continue;
        const at = Math.min(lines.length - 1, Math.floor(offset / budget));
        const position = positions[at];
        if (position === undefined) continue;
        const x0 = MARGIN + (offset % budget) * size * 0.52;
        const x1 = Math.min(WIDTH - MARGIN, x0 + Math.max(8, link.text.length * size * 0.52));
        const y = position.y;
        const resolved = destinationOf(link.href, manifest, base);
        const rect = `[${Math.round(x0)} ${Math.round(y - 2)} ${Math.round(x1)} ${Math.round(y + size * 1.2)}]`;
        const action = resolved.dest !== undefined
          ? `<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] /A << /S /GoTo /D (${resolved.dest}) >> >>`
          : `<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] /A << /S /URI /URI (${pdfString(resolved.uri ?? "")}) >> >>`;
        pages[position.page]!.annots.push({ rect: [x0, y, x1, y + size], action });
      }
    }
  }
  return { pages, anchors };
}

/** Renders the verified print document to a deterministic PDF with metadata, an outline, and link annotations. */
export function renderPdf(
  site: { readonly config: { readonly base: string } },
  manifest: OfflineExportManifest,
  printHtml: string,
): Uint8Array {
  const { pages, anchors } = layout(manifest, printHtml, site.config.base);
  const bookmarks: readonly OfflineExportBookmark[] = manifest.bookmarks;
  const firstOutline = 7;
  const pagesBase = firstOutline + bookmarks.length;
  let next = pagesBase;
  const pageObjects = pages.map((page) => {
    const object = next;
    next += 2 + page.annots.length;
    return object;
  });
  const pageRef = (index: number): number => pageObjects[index] ?? pagesBase;
  const pageIndex = (anchor: string, url: string): number => {
    const found = anchors.get(anchor);
    if (found !== undefined) return found.page;
    const at = manifest.pages.findIndex((page) => page.url === url);
    return at === -1 ? 0 : at + 2;
  };
  const destOf = (bookmark: OfflineExportBookmark): string => {
    const page = pageIndex(bookmark.anchor, bookmark.url);
    const y = anchors.get(bookmark.anchor)?.y ?? HEIGHT - MARGIN;
    return `[${pageRef(page)} 0 R /XYZ 0 ${Math.round(y)} 0]`;
  };

  const objects: string[] = [];
  const children = pages.map((_page, index) => `${pageRef(index)} 0 R`).join(" ");
  const outlineKids = bookmarks.map((_bookmark, index) => {
    const ref = firstOutline + index;
    const prev = index === 0 ? "" : ` /Prev ${ref - 1} 0 R`;
    const nextRef = index === bookmarks.length - 1 ? "" : ` /Next ${ref + 1} 0 R`;
    return `${ref} 0 obj\n<< /Title (${pdfString(bookmarks[index]!.title)}) /Parent 3 0 R${prev}${nextRef} /Dest ${destOf(bookmarks[index]!)} >>\nendobj\n`;
  });
  const dests = [...anchors.entries()]
    .map(([anchor, at]) => `/${pdfName(anchor)} [${pageRef(at.page)} 0 R /XYZ 0 ${Math.round(at.y)} 0]`)
    .join(" ");
  const outline =
    bookmarks.length === 0
      ? "<< /Type /Outlines /Count 0 >>"
      : `<< /Type /Outlines /First ${firstOutline} 0 R /Last ${firstOutline + bookmarks.length - 1} 0 R /Count ${bookmarks.length} >>`;
  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Outlines 3 0 R /Lang (${pdfString(manifest.metadata.lang)}) /Dests << ${dests} >> >>\nendobj\n`);
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${children}] /Count ${pages.length} >>\nendobj\n`);
  objects.push(`3 0 obj\n${outline}\nendobj\n`);
  objects.push(
    `4 0 obj\n<< /Title (${pdfString(manifest.metadata.title)})${manifest.metadata.description === undefined ? "" : ` /Subject (${pdfString(manifest.metadata.description)})`} /Creator (mizzen ${pdfString(manifest.metadata.version)}) /Producer (${PDF_RENDERER}) >>\nendobj\n`,
  );
  objects.push(`5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`);
  objects.push(`6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n`);
  objects.push(...outlineKids);

  for (const [index, page] of pages.entries()) {
    const pageObject = pageRef(index);
    const contentObject = pageObject + 1;
    const annots = page.annots.length === 0 ? "" : ` /Annots [${page.annots.map((_a, at) => `${pageObject + 2 + at} 0 R`).join(" ")}]`;
    objects.push(
      `${pageObject} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${WIDTH} ${HEIGHT}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents ${contentObject} 0 R${annots} >>\nendobj\n`,
    );
    const content = page.lines.join("\n");
    objects.push(`${contentObject} 0 obj\n<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream\nendobj\n`);
    page.annots.forEach((annot, at) => objects.push(`${pageObject + 2 + at} 0 obj\n${annot.action}\nendobj\n`));
  }

  const header = "%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n";
  let body = header;
  const offsets: number[] = [];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += object;
  }
  const xrefAt = Buffer.byteLength(body, "latin1");
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (const offset of offsets) xref.push(`${String(offset).padStart(10, "0")} 00000 n \n`);
  body += xref.join("");
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, "latin1"));
}
