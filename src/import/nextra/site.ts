/**
 * Reads a Nextra Pages Router site as data: the order its `_meta.json` files declare, the URL each page answers at on
 * both sides, and how the import treats every MDX component. The order falls back to code points for anything a meta
 * file does not name, so two runs read the same order. A meta key with no Mizzen equivalent, an MDX expression, and a
 * component with no Markdown directive are named with their position; nothing is guessed or dropped.
 */
import type {
  Diagnostic,
  NextraComponent,
  NextraFolder,
  NextraSite,
  NextraSiteFile,
  NextraSiteResult,
  NextraUrl,
  SourcePos,
} from "../../contracts/index.ts";
import { pageUrl } from "../mapping.ts";

/** The folder Nextra's Pages Router serves; version 1 reads only this one. */
export const NEXTRA_PAGES_ROOT = "pages";

const MARKDOWN = /\.mdx?$/i;
const META = "_meta.json";
const IMPORT = /^\s*import\s/;
const ESM_EXPORT = /^\s*export\s+(?:const|default|function|async|let|var)\b/;
const OPEN_TAG = /<([A-Z][\w.]*)((?:\s[^<>]*?)?)(\/?)>/g;
const EXPRESSION = /\{[^}]*\}/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** The Nextra components the import knows; only `Callout` has a Markdown directive to become. */
const COMMON = new Set(["Bleed", "Callout", "Card", "Cards", "FileTree", "Steps", "Tab", "Tabs"]);
const CONVERTED = new Set(["Callout"]);

/** One position at a line of a source file. */
function at(file: string, line: number, column = 1): SourcePos {
  return { file, line, column, endLine: line, endColumn: column };
}

function diagnostic(file: string, id: string, severity: "error" | "warning", message: string, line: number): Diagnostic {
  return { id, severity, message, pos: at(file, line) };
}

/** Compares by code point, never by locale, so two runs order the same. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The folder that holds `relative`, or `""` at the pages root. */
function folderOf(relative: string): string {
  const slash = relative.lastIndexOf("/");
  return slash === -1 ? "" : relative.slice(0, slash);
}

/** The last segment of `relative`. */
function nameOf(relative: string): string {
  const slash = relative.lastIndexOf("/");
  return slash === -1 ? relative : relative.slice(slash + 1);
}

/** The page's name without its extension: `guide/install.mdx` becomes `install`. */
function keyOf(relative: string): string {
  return nameOf(relative).replace(MARKDOWN, "");
}

/** The 1-based line of the first line that writes `"key"` at or after `from`, or `from` when the text does not. */
function lineOfKey(text: string, key: string, from = 1): number {
  const needle = `${JSON.stringify(key)}:`;
  const lines = text.split("\n");
  for (let index = from - 1; index < lines.length; index += 1) {
    if (lines[index]?.includes(needle) === true) return index + 1;
  }
  return from;
}

/** The line a JSON syntax error names, or 1 when the message carries no position. */
function lineOfJsonError(message: string, text: string): number {
  const named = /\(line (\d+) column \d+\)/.exec(message)?.[1];
  if (named !== undefined) return Number(named);
  const position = /position (\d+)/.exec(message)?.[1];
  if (position === undefined) return 1;
  return text.slice(0, Number(position)).split("\n").length;
}

/** One `_meta.json` entry: the key it orders and the title it gives, or `undefined` when it gives none. */
interface MetaEntry {
  readonly key: string;
  readonly title?: string;
  /** 1-based line of the key. */
  readonly line: number;
}

/** One title a page or folder gets from its `_meta.json`, keyed by the folder and the entry's key. */
interface MetaFile {
  readonly entries: readonly MetaEntry[];
}

/** Whether a value is a JSON object rather than an array or a scalar. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads one `_meta.json` into its ordered entries, refusing a file that is not a JSON object. */
function metaOf(file: NextraSiteFile, diagnostics: Diagnostic[]): MetaFile | undefined {
  let data: unknown;
  try {
    data = JSON.parse(file.text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    diagnostics.push(
      diagnostic(file.path, "nextra.meta", "error", `${file.path} is not valid JSON: ${message}`, lineOfJsonError(message, file.text)),
    );
    return undefined;
  }
  if (!isRecord(data)) {
    diagnostics.push(diagnostic(file.path, "nextra.meta", "error", `${file.path} must be a JSON object of titles and options.`, 1));
    return undefined;
  }
  const entries: MetaEntry[] = [];
  for (const [key, value] of Object.entries(data)) {
    const line = lineOfKey(file.text, key);
    if (typeof value === "string") {
      entries.push({ key, title: value, line });
      continue;
    }
    const title = isRecord(value) && typeof value.title === "string" ? value.title : undefined;
    if (isRecord(value)) {
      for (const nested of Object.keys(value)) {
        if (nested === "title") continue;
        diagnostics.push(
          diagnostic(
            file.path,
            "nextra.meta-key",
            "warning",
            `\`${key}.${nested}\` has no Mizzen equivalent; the entry is imported and a person reviews it.`,
            lineOfKey(file.text, nested, line),
          ),
        );
      }
    } else {
      diagnostics.push(
        diagnostic(file.path, "nextra.meta-key", "warning", `\`${key}\` is neither a title string nor a mapping; the page keeps its own title.`, line),
      );
    }
    entries.push({ key, line, ...(title === undefined ? {} : { title }) });
  }
  return { entries };
}

/** A folder name as a title when the source gives none. */
function humanize(name: string): string {
  return name.replace(/[-_]+/g, " ");
}

/** The page's title: its first `# ` heading, then its file name with separators as spaces. */
function titleOf(text: string, relative: string): string {
  const heading = /^#\s+(.+?)\s*$/m.exec(text)?.[1];
  if (heading !== undefined && heading !== "") return heading;
  const name = keyOf(relative);
  return (name === "" ? relative : name).replace(/[-_]+/g, " ");
}

/** `index` is the folder's own page, so it is not part of its URL. */
function sourceUrlOf(relative: string): string {
  const segments = relative.replace(MARKDOWN, "").split("/");
  if (segments[segments.length - 1] === "index") segments.pop();
  return segments.length === 0 ? "/" : `/${segments.join("/")}`;
}

/** Rewrites a callout tag alone on its line into the directive the engine already renders, or `undefined` for any other shape. */
function calloutDirective(line: string): { directive: string; selfClosing: boolean } | undefined {
  const match = /^\s*<Callout\b([^<>]*?)(\/?)>\s*$/.exec(line);
  if (match === null) return undefined;
  const attributes = match[1] ?? "";
  if (match[2] === "/") return { directive: "", selfClosing: true };
  const type = /\stype\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attributes);
  const title = /\stitle\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(attributes);
  const kind = type?.[1] ?? type?.[2] ?? "default";
  const name = kind === "warning" ? "warning" : kind === "error" ? "danger" : "note";
  const label = title?.[1] ?? title?.[2];
  return { directive: label === undefined || label === "" ? `:::${name}` : `:::${name}[${label}]`, selfClosing: false };
}

/** The lines of a page's front matter, so its prose is not mistaken for MDX. */
function frontMatterLines(text: string): number {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(text);
  return match === null ? 0 : match[0].split("\n").length - 1;
}

/** What one page's conversion found: its Markdown, the components it writes, and the diagnostics to report. */
interface Analysis {
  readonly contents: string;
  readonly components: readonly NextraComponent[];
  readonly diagnostics: readonly Diagnostic[];
}

/** Converts one page: strips theme imports, rewrites standalone callouts, and reports every other MDX construct. */
function analyse(text: string, file: string): Analysis {
  const lines = text.split(/\r?\n/);
  const body = frontMatterLines(text);
  const components: NextraComponent[] = [];
  const diagnostics: Diagnostic[] = [];
  const out: string[] = [];
  const closes = new Set<number>();
  let fence = "";

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (index < body) {
      out.push(line);
      continue;
    }
    const marker = FENCE.exec(line)?.[1];
    if (fence !== "") {
      if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) fence = "";
      out.push(line);
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      out.push(line);
      continue;
    }
    if (IMPORT.test(line)) continue;

    const callout = calloutDirective(line);
    if (callout !== undefined && !callout.selfClosing) {
      let close = index + 1;
      while (close < lines.length && !/^\s*<\/Callout>\s*$/.test(lines[close] ?? "")) close += 1;
      if (close < lines.length) {
        closes.add(close);
        out.push(`${/^\s*/.exec(line)?.[0] ?? ""}${callout.directive}`);
        components.push({ file, name: "Callout", line: index + 1, state: "converted" });
        continue;
      }
    }
    if (closes.has(index)) {
      out.push(`${/^\s*/.exec(line)?.[0] ?? ""}:::`);
      continue;
    }

    if (ESM_EXPORT.test(line)) {
      diagnostics.push(
        diagnostic(file, "nextra.export", "warning", "an ESM export stays as written; move the metadata into front matter by hand.", index + 1),
      );
    }
    const tags = [...line.matchAll(OPEN_TAG)];
    for (const tag of tags) {
      const name = tag[1]!;
      const selfClosing = tag[3] === "/";
      if (CONVERTED.has(name) && !selfClosing) {
        components.push({
          file,
          name,
          line: index + 1,
          state: "common",
          reason: `\`<${name}>\` is not alone on its lines; rewrite it as a \`:::\` directive by hand.`,
        });
        continue;
      }
      if (CONVERTED.has(name) && selfClosing) {
        components.push({
          file,
          name,
          line: index + 1,
          state: "common",
          reason: `a self-closing \`<${name}>\` has no body; review it by hand.`,
        });
        continue;
      }
      if (COMMON.has(name)) {
        components.push({
          file,
          name,
          line: index + 1,
          state: "common",
          reason: `a Nextra \`<${name}>\` has no Markdown directive; the tag stays and a person reviews it.`,
        });
        continue;
      }
      components.push({
        file,
        name,
        line: index + 1,
        state: "custom",
        reason: `\`<${name}>\` is a custom MDX component; replace it by hand.`,
      });
    }
    const prose = tags.length === 0 ? line : line.replace(OPEN_TAG, "");
    if (tags.length === 0 && !ESM_EXPORT.test(line) && EXPRESSION.test(prose)) {
      diagnostics.push(
        diagnostic(file, "nextra.expression", "warning", "an MDX expression stays as written; replace it by hand.", index + 1),
      );
    }
    out.push(line);
  }

  for (const component of components) {
    if (component.reason === undefined) continue;
    diagnostics.push(diagnostic(file, "nextra.component", "warning", component.reason, component.line));
  }
  return { contents: out.join("\n"), components, diagnostics };
}

/** The converted page text, with theme imports removed and each standalone callout rewritten as a directive. */
export function convertNextraPage(text: string): string {
  return analyse(text, "").contents;
}

/** Reads every page a Nextra site holds, in the order its `_meta.json` files and their code-point fallback declare. */
export function readNextraSiteOf(files: readonly NextraSiteFile[]): NextraSiteResult {
  const diagnostics: Diagnostic[] = [];
  const prefix = `${NEXTRA_PAGES_ROOT}/`;
  const pages = files.filter((file) => file.path.startsWith(prefix) && MARKDOWN.test(file.path) && !nameOf(file.path).startsWith("_"));
  if (pages.length === 0) {
    diagnostics.push(
      diagnostic(NEXTRA_PAGES_ROOT, "nextra.pages-missing", "error", `the source holds no Markdown page under \`${prefix}\`.`, 1),
    );
    return { diagnostics };
  }

  const metas = new Map<string, MetaFile>();
  for (const file of files) {
    if (!file.path.startsWith(prefix) || nameOf(file.path) !== META) continue;
    const meta = metaOf(file, diagnostics);
    if (meta !== undefined) metas.set(folderOf(file.path.slice(prefix.length)), meta);
  }

  const byRelative = new Map(pages.map((file) => [file.path.slice(prefix.length), file]));
  const directories = new Set<string>([""]);
  for (const relative of byRelative.keys()) {
    let folder = folderOf(relative);
    while (folder !== "" && !directories.has(folder)) {
      directories.add(folder);
      folder = folderOf(folder);
    }
  }

  /** The page files and subfolders directly in `folder`, keyed by the name a meta entry uses. */
  const membersOf = (folder: string): Map<string, { page?: string; folder?: string }> => {
    const members = new Map<string, { page?: string; folder?: string }>();
    for (const relative of byRelative.keys()) {
      if (folderOf(relative) === folder) members.set(keyOf(relative), { page: relative });
    }
    for (const child of directories) {
      if (child !== "" && folderOf(child) === folder) {
        const known = members.get(nameOf(child)) ?? {};
        members.set(nameOf(child), { ...known, folder: child });
      }
    }
    return members;
  };

  /** The children of `folder` in meta order, then the names the meta file leaves out in code-point order. */
  const orderedOf = (folder: string): { name: string; title?: string }[] => {
    const members = membersOf(folder);
    const ordered: { name: string; title?: string }[] = [];
    const used = new Set<string>();
    for (const entry of metas.get(folder)?.entries ?? []) {
      if (!members.has(entry.key)) {
        diagnostics.push(
          diagnostic(
            `${prefix}${folder === "" ? "" : `${folder}/`}${META}`,
            "nextra.meta-missing",
            "warning",
            `\`${entry.key}\` names no page or folder here; the entry is ignored and a person reviews it.`,
            entry.line,
          ),
        );
        continue;
      }
      if (used.has(entry.key)) continue;
      used.add(entry.key);
      ordered.push({ name: entry.key, ...(entry.title === undefined ? {} : { title: entry.title }) });
    }
    for (const name of [...members.keys()].filter((key) => !used.has(key)).sort(byCodePoint)) ordered.push({ name });
    return ordered;
  };

  const navigation: NextraUrl[] = [];
  const folders: NextraFolder[] = [];
  const components: NextraComponent[] = [];
  const visit = (folder: string): void => {
    for (const child of orderedOf(folder)) {
      const member = membersOf(folder).get(child.name)!;
      if (member.page !== undefined) {
        const file = byRelative.get(member.page)!;
        const analysis = analyse(file.text, file.path);
        components.push(...analysis.components);
        diagnostics.push(...analysis.diagnostics);
        navigation.push({
          source: file.path,
          sourceUrl: sourceUrlOf(member.page),
          destination: member.page.replace(MARKDOWN, ".md"),
          url: pageUrl(member.page.replace(MARKDOWN, ".md")),
          title: child.title ?? titleOf(file.text, member.page),
        });
        continue;
      }
      folders.push({ path: member.folder!, title: child.title ?? humanize(child.name) });
      visit(member.folder!);
    }
  };
  visit("");

  const site: NextraSite = {
    version: 1,
    format: "mizzen-nextra-site",
    pagesRoot: NEXTRA_PAGES_ROOT,
    navigation,
    folders,
    components,
  };
  return { site, diagnostics: diagnostics.sort((a, b) => sortDiagnostics(a, b)) };
}

/** Orders diagnostics by file, line, column, then id, so the report reads the same in two runs. */
function sortDiagnostics(a: Diagnostic, b: Diagnostic): number {
  const left = a.pos ?? { file: "", line: 0, column: 0 };
  const right = b.pos ?? { file: "", line: 0, column: 0 };
  return byCodePoint(left.file, right.file) || left.line - right.line || left.column - right.column || byCodePoint(a.id, b.id);
}
