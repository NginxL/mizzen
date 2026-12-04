/**
 * Converts one Docsify Markdown page. Docsify writes browser routes as `#/guide/install`, renders `{{ … }}` with Vue,
 * and marks sidebar exclusions with `{docsify-ignore}`. The import rewrites a hash route to the page it names, keeps
 * Vue text exactly as written and reports it at its line, and removes the ignore marker while reporting its position.
 * Nothing is executed and nothing is guessed: a construct the import cannot carry stays visible as a manual item.
 */
import type { Diagnostic, SourcePos } from "../../contracts/index.ts";

/** A page's converted text and every construct that needs a person. */
export interface ConvertedPage {
  readonly contents: string;
  readonly diagnostics: readonly Diagnostic[];
}

/** Splits a page into the front matter prefix, when it has one, and the body. */
export function splitFrontMatter(contents: string): { prefix: string; body: string } {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n/u.exec(contents);
  return match === null ? { prefix: "", body: contents } : { prefix: match[0], body: contents.slice(match[0].length) };
}

/** A position at one line of a source file. */
function at(file: string, line: number, column: number): SourcePos {
  return { file, line, column, endLine: line, endColumn: column };
}

/** A diagnostic at one line and column. */
function finding(file: string, line: number, column: number, id: string, message: string): Diagnostic {
  return { id, severity: "warning", message, pos: at(file, line, column) };
}

/** Blanks inline code spans, keeping every column, so a sample in backticks is not read as a directive. */
function withoutInlineCode(line: string): string {
  return line.replace(/`[^`\n]*`/gu, (span) => " ".repeat(span.length));
}

/** A hash route link: `[label](#/guide/install)` and its optional query or fragment. */
const HASH_ROUTE = /\]\(\s*#(\/[^)\s]*)\s*\)/gu;

/** A Docsify ignore marker written in the page. */
const IGNORE_MARKER = /\{docsify-[a-z-]+\}/gu;

/** A Vue interpolation. */
const VUE_INTERPOLATION = /\{\{[^{}\n]+\}\}/gu;

/** A Vue directive attribute inside an HTML tag. */
const VUE_DIRECTIVE = /\s(v-(?:if|else-if|else|for|model|show|bind|on|html|text|once|pre|cloak|slot))(?=\s|=|>)/gu;

/** How one hash route resolves: the path the shared link rewriter maps, or `undefined` when it names no page. */
export type RouteResolver = (route: string) => string | undefined;

/**
 * Converts one page: front matter and body stay byte for byte, except that an ignore marker is removed and a hash route
 * is rewritten to the path of the page it names. Vue text, a hash route with no page, and a Vue directive are reported
 * at their own line and left as written.
 */
export function convertDocsifyPage(contents: string, file: string, resolve: RouteResolver): ConvertedPage {
  const { prefix, body } = splitFrontMatter(contents);
  const diagnostics: Diagnostic[] = [];
  const lines = body.split("\n");
  let fence: string | undefined;
  for (const [index, line] of lines.entries()) {
    const number = index + 1;
    const trimmed = line.trimStart();
    const marker = /^(`{3,}|~{3,})/u.exec(trimmed)?.[1];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker[0];
      else if (trimmed.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;

    const scanned = withoutInlineCode(line);
    const spans: string[] = [];
    let converted = line.replace(/`[^`\n]*`/gu, (span) => {
      spans.push(span);
      return `\u0000${spans.length - 1}\u0000`;
    });

    for (const match of scanned.matchAll(IGNORE_MARKER)) {
      diagnostics.push(
        finding(file, number, (match.index ?? 0) + 1, "docsify.directive", `Docsify marker \`${match[0]}\` is removed; the sidebar no longer excludes this content.`),
      );
    }
    converted = converted.replace(IGNORE_MARKER, "");

    for (const match of scanned.matchAll(VUE_INTERPOLATION)) {
      diagnostics.push(
        finding(file, number, (match.index ?? 0) + 1, "docsify.vue", "Vue interpolation runs in the browser; a person must render this value."),
      );
    }
    for (const match of scanned.matchAll(VUE_DIRECTIVE)) {
      diagnostics.push(
        finding(file, number, (match.index ?? 0) + 1, "docsify.vue", `Vue directive \`${match[1]}\` runs in the browser; a person must render this element.`),
      );
    }

    converted = converted.replace(HASH_ROUTE, (whole: string, route: string) => {
      const target = resolve(route);
      if (target === undefined) {
        const column = (scanned.indexOf(whole) >= 0 ? scanned.indexOf(whole) : 0) + 1;
        diagnostics.push(
          finding(file, number, column, "docsify.route", `route \`#${route}\` names no imported page; the link is left as written.`),
        );
        return whole;
      }
      return `](${target})`;
    });
    lines[index] = converted.replace(/\u0000(\d+)\u0000/gu, (_, index: string) => spans[Number(index)] ?? "");
  }
  return { contents: prefix + lines.join("\n"), diagnostics };
}

/** Every cover line that Docsify paints as a background rather than showing as page content. */
export function coverBackgroundLines(contents: string): number[] {
  const lines: number[] = [];
  for (const [index, line] of splitFrontMatter(contents).body.split("\n").entries()) {
    if (/^\s*!\[[^\]]*\]\([^)]*\)\s*$/u.test(line) || /^\s*<img\b[^>]*>\s*$/u.test(line)) lines.push(index + 1);
  }
  return lines;
}

/** A diagnostic for a cover image that Docsify used as the page background. */
export function coverBackgroundFinding(file: string, line: number): Diagnostic {
  return finding(
    file,
    line,
    1,
    "docsify.cover",
    "Docsify paints this image as the cover background; the import keeps it inline, so a person must restyle it.",
  );
}
