/**
 * Converts one Jekyll page's front matter and reports its Liquid. The body is left byte for byte. `title`,
 * `description`, `date`, and the other data keys carry over; a `permalink` line is rewritten to the exact URL the
 * source answered at; `layout` and any key with no Mizzen equivalent are commented out at their own line and reported,
 * so a Jekyll layout name never becomes a theme error and no value is dropped.
 *
 * Liquid is not executed. Each tag outside a code fence is reported at its line and column and its source stays in the
 * page, so an unsupported plugin is a manual item rather than lost content. An invalid or unclosed front matter block
 * is left for the engine to report, so the importer never guesses at half a page.
 */
import type { Diagnostic, SourcePos } from "../../contracts/index.ts";
import { parseFrontMatter } from "../../content/frontmatter.ts";

/** The keys whose meaning carries over unchanged; every other key is kept as a comment for a person. */
const KEPT: ReadonlySet<string> = new Set([
  "title",
  "description",
  "date",
  "categories",
  "category",
  "tags",
  "author",
  "image",
  "excerpt",
  "lang",
  "published",
  "last_modified_at",
  "canonical_url",
  "redirect_from",
  "redirect_to",
  "search",
  "toc",
  "order",
]);

/** One page's parsed facts, before its URL is known. */
export interface JekyllPage {
  readonly data: Readonly<Record<string, unknown>>;
  readonly body: string;
  readonly bodyLine: number;
  readonly diagnostics: readonly Diagnostic[];
  /** 1-based line of a front matter `permalink`, when the page declares one. */
  readonly permalinkLine?: number;
}

/** One converted page and every setting that needs a person. */
export interface FrontMatterConversion {
  readonly contents: string;
  readonly diagnostics: readonly Diagnostic[];
}

/** A diagnostic at one line of a page. */
function warning(id: string, message: string, file: string, line: number, text: string): Diagnostic {
  const pos: SourcePos = { file, line, column: 1, endLine: line, endColumn: Math.max(text.length, 1) };
  return { id, severity: "warning", message, pos };
}

/** The opening and closing `---` lines, when the file has a closed block at the top. */
function blockOf(lines: readonly string[]): { readonly close: number } | undefined {
  const fence = (line: string | undefined): boolean => (line ?? "").replace(/\r$/u, "").trim() === "---";
  if (!fence(lines[0])) return undefined;
  for (let index = 1; index < lines.length; index++) {
    if (fence(lines[index])) return { close: index };
  }
  return undefined;
}

/** The top-level key a front matter line declares, if it declares one. */
function keyOf(line: string): string | undefined {
  return /^([A-Za-z_][\w-]*)\s*:/u.exec(line)?.[1];
}

/** A line without its terminator, for a comparison. */
function text(line: string): string {
  return line.replace(/\r$/u, "");
}

/** Reads one page's front matter and body. */
export function readPage(contents: string, file: string): JekyllPage {
  const parsed = parseFrontMatter(contents, file);
  const lines = contents.split("\n");
  const block = blockOf(lines);
  let permalinkLine: number | undefined;
  if (block !== undefined) {
    for (let index = 1; index < block.close; index++) {
      if (keyOf(lines[index] ?? "") === "permalink") permalinkLine = index + 1;
    }
  }
  return {
    data: parsed.data,
    body: parsed.body,
    bodyLine: parsed.bodyLine,
    diagnostics: parsed.diagnostics,
    ...(permalinkLine === undefined ? {} : { permalinkLine }),
  };
}

/** Replaces the front matter's permalink with `url`, and comments out every key the import cannot carry. */
export function convertFrontMatter(contents: string, file: string, url: string): FrontMatterConversion {
  const lines = contents.split("\n");
  const block = blockOf(lines);
  if (block === undefined) return { contents, diagnostics: [] };

  const diagnostics: Diagnostic[] = [];
  const out: string[] = [`${lines[0] ?? "---"}`, `permalink: ${JSON.stringify(url)}`];
  for (let index = 1; index < block.close; index++) {
    const line = lines[index] ?? "";
    const key = keyOf(line);
    if (key === undefined) {
      out.push(line);
      continue;
    }
    if (key === "permalink") continue;
    if (key === "layout" || !KEPT.has(key)) {
      out.push(`#${line}`);
      diagnostics.push(
        warning(
          "import-jekyll.front-matter",
          `Jekyll front matter \`${key}\` has no Mizzen equivalent; it is kept as a comment for a person to convert.`,
          file,
          index + 1,
          text(line),
        ),
      );
      continue;
    }
    out.push(line);
  }
  out.push(...lines.slice(block.close));
  return { contents: out.join("\n"), diagnostics };
}

/** The name a Liquid tag opens with, or the expression a variable prints. */
function liquidName(match: string): { readonly kind: "tag" | "variable"; readonly name: string } {
  const inner = match.replace(/^\{[{%]-?/u, "").replace(/-?[}%]\}$/u, "").trim();
  const name = inner.split(/\s+/u)[0] ?? inner;
  return { kind: match.startsWith("{{") ? "variable" : "tag", name };
}

/** Every Liquid tag or variable outside a code fence, each at its own line and columns. */
export function liquidDiagnostics(contents: string, file: string): Diagnostic[] {
  const { body, bodyLine } = parseFrontMatter(contents, file);
  const lines = body.split(/\r?\n/u);
  const diagnostics: Diagnostic[] = [];
  const fence = /^ {0,3}(`{3,}|~{3,})/u;
  let code = "";
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const marker = fence.exec(line)?.[1];
    if (code !== "") {
      if (marker !== undefined && marker[0] === code[0] && marker.length >= code.length) code = "";
      continue;
    }
    if (marker !== undefined) {
      code = marker;
      continue;
    }
    for (const match of line.matchAll(/\{\{-?[\s\S]*?-?\}\}|\{%-?[\s\S]*?-?%\}/gu)) {
      const at = match.index ?? 0;
      const { kind, name } = liquidName(match[0]);
      const sourceLine = bodyLine + index;
      diagnostics.push({
        id: "import-jekyll.liquid",
        severity: "warning",
        message: `Liquid ${kind} \`${name}\` has no import equivalent; its source is kept for a person to convert.`,
        pos: {
          file,
          line: sourceLine,
          column: at + 1,
          endLine: sourceLine,
          endColumn: at + match[0].length,
        },
      });
    }
  }
  return diagnostics;
}
