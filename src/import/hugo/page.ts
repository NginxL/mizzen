/**
 * One Hugo page: its YAML or TOML front matter becomes the keys Mizzen reads, a supported shortcode becomes Markdown,
 * and every other form is named at its line and left as written. A page-bundle reference is checked against the source
 * file list, so a missing image or page is reported instead of guessed. Fenced code is never touched.
 */
import { posix } from "node:path";
import { isMap, isScalar, LineCounter, parseDocument, stringify } from "yaml";
import type { Diagnostic, HugoPage, HugoSetting, HugoShortcode, HugoTaxonomy } from "../../contracts/index.ts";
import { parseToml } from "./toml.ts";

/** The source facts a page conversion needs to check its references. */
export interface HugoPageOptions {
  /** Every regular file under the source root, `/`-separated. */
  readonly files: readonly string[];
  readonly contentDir: string;
  readonly staticDir: string;
}

/** One front matter key as the source writes it, with its 1-based line and decoded value. */
interface RawKey {
  readonly key: string;
  readonly line: number;
  readonly value?: unknown;
}

/** The front matter block at the top of a page: its format, inner lines, body, and the body's first 1-based line. */
interface Block {
  readonly kind: "yaml" | "toml";
  readonly lines: readonly string[];
  readonly body: string;
  readonly bodyLine: number;
}

/** A diagnostic at one line of the page, from the first to the last column. */
function finding(file: string, id: string, severity: "error" | "warning", message: string, line: number, column = 1, endColumn = column): Diagnostic {
  return { id, severity, message, pos: { file, line, column, endLine: line, endColumn } };
}

/** The front matter block, when the page opens with a closed `---` or `+++` fence. */
function blockOf(contents: string): Block | undefined {
  const lines = contents.split(/\r?\n/);
  const fence = lines[0]?.trim();
  if (fence !== "---" && fence !== "+++") return undefined;
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === fence);
  if (close === -1) return undefined;
  return { kind: fence === "---" ? "yaml" : "toml", lines: lines.slice(1, close), body: lines.slice(close + 1).join("\n"), bodyLine: close + 2 };
}

/** The keys a YAML front matter block names, or the parser's error at its line in the page. */
function yamlKeys(file: string, block: Block): { readonly keys: readonly RawKey[]; readonly diagnostics: readonly Diagnostic[] } {
  const counter = new LineCounter();
  const doc = parseDocument(block.lines.join("\n"), { lineCounter: counter });
  const error = doc.errors[0];
  if (error !== undefined) {
    const line = 1 + (error.linePos?.[0]?.line ?? 1);
    return { keys: [], diagnostics: [finding(file, "hugo.front-matter", "error", `the front matter is not valid YAML: ${error.message}`, line)] };
  }
  const root = doc.contents;
  if (!isMap(root)) {
    return { keys: [], diagnostics: [finding(file, "hugo.front-matter", "error", "the front matter must be a mapping of keys to values.", 1)] };
  }
  const data = doc.toJS() as Record<string, unknown> | null;
  const keys: RawKey[] = [];
  for (const pair of root.items) {
    const keyNode = pair.key;
    if (!isScalar(keyNode) || typeof keyNode.value !== "string") continue;
    const range = (keyNode as { range?: readonly number[] }).range;
    const line = range === undefined ? 1 : counter.linePos(range[0]!).line;
    keys.push({ key: keyNode.value, line: line + 1, value: data?.[keyNode.value] });
  }
  return { keys, diagnostics: [] };
}

/** The keys a TOML front matter block names, or the parser's error at its line in the page. */
function tomlKeys(file: string, block: Block): { readonly keys: readonly RawKey[]; readonly diagnostics: readonly Diagnostic[] } {
  const parsed = parseToml(block.lines.join("\n"));
  if (parsed.error !== undefined) {
    return {
      keys: [],
      diagnostics: [
        finding(file, "hugo.front-matter", "error", `the front matter is not TOML the import reads: ${parsed.error.message}`, parsed.error.line + 1),
      ],
    };
  }
  const keys: RawKey[] = [];
  for (const table of parsed.document!.tables) {
    if (table.key.length === 1) keys.push({ key: table.key[0]!, line: table.line + 1 });
  }
  for (const entry of parsed.document!.entries) {
    if (entry.key.length === 1) keys.push({ key: entry.key[0]!, line: entry.line + 1, value: entry.value });
  }
  return { keys, diagnostics: [] };
}

/** The keys whose meaning carries over, and the Mizzen name each one takes. */
const CARRIED: Readonly<Record<string, string>> = {
  title: "title",
  description: "description",
  weight: "order",
  aliases: "redirect_from",
  image: "image",
};

/** One key as YAML text, so the converted front matter is byte-identical in every run. */
function entryOf(key: string, value: unknown): string {
  return stringify({ [key]: value });
}

/** One unsupported key kept as a comment, at its own lines, so a person can still read the value. */
function commentOf(key: string, value: unknown): string {
  if (value === undefined) return `# ${key}\n`;
  return entryOf(key, value)
    .trimEnd()
    .split("\n")
    .map((line) => `# ${line}`)
    .join("\n")
    .concat("\n");
}

/** The front matter as YAML and the keys it carries, or every reason the page needs a person. */
function convertFrontMatter(
  file: string,
  block: Block,
  taxonomies: ReadonlySet<string>,
): { readonly contents: string; readonly frontMatter: readonly HugoSetting[]; readonly diagnostics: readonly Diagnostic[] } {
  const parsed = block.kind === "yaml" ? yamlKeys(file, block) : tomlKeys(file, block);
  if (parsed.diagnostics.length > 0) {
    return { contents: "", frontMatter: [], diagnostics: parsed.diagnostics };
  }

  const lines: string[] = [];
  const frontMatter: HugoSetting[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const key of parsed.keys) {
    if (key.key === "draft") {
      if (key.value === true) {
        lines.push("published: false\n");
        frontMatter.push({ key: key.key, line: key.line, state: "supported" });
      } else if (key.value === false) {
        frontMatter.push({ key: key.key, line: key.line, state: "supported" });
      } else {
        diagnostics.push(finding(file, "hugo.front-matter", "warning", "`draft` is not a boolean; it is kept as a comment for a person.", key.line));
        lines.push(commentOf(key.key, key.value));
        frontMatter.push({ key: key.key, line: key.line, state: "unsupported", reason: "the value is not a boolean" });
      }
      continue;
    }

    const target = CARRIED[key.key];
    if (target !== undefined) {
      lines.push(entryOf(target, key.value));
      frontMatter.push({ key: key.key, line: key.line, state: "supported" });
      continue;
    }

    const taxonomy = taxonomies.has(key.key);
    const reason = taxonomy
      ? "Mizzen has no taxonomy model; the terms are kept as a comment for a person"
      : "no Mizzen equivalent; it is kept as a comment for a person";
    diagnostics.push(
      finding(
        file,
        taxonomy ? "hugo.taxonomy" : "hugo.front-matter",
        "warning",
        taxonomy
          ? `Hugo taxonomy \`${key.key}\` has no Mizzen equivalent: ${reason}.`
          : `Hugo front matter \`${key.key}\` has ${reason}.`,
        key.line,
      ),
    );
    lines.push(commentOf(key.key, key.value));
    frontMatter.push({ key: key.key, line: key.line, state: "unsupported", reason });
  }

  return { contents: lines.join(""), frontMatter, diagnostics };
}

/** One `key="value"` shortcode argument. */
function attributesOf(text: string): Readonly<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const match of text.matchAll(/([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g)) {
    found[match[1]!] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return found;
}

/** The first quoted or bare page a `ref` names, or `undefined` when it names none. */
function pageOf(text: string): string | undefined {
  const match = /^\s*(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(text);
  const page = match?.[1] ?? match?.[2] ?? match?.[3];
  return page === undefined || page === "" ? undefined : page;
}

/** True when the source holds the file an image reference names, or the reference leaves the site. */
function holdsAsset(src: string, source: string, options: HugoPageOptions): boolean {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(src)) return true;
  const candidate = src.startsWith("/")
    ? options.staticDir === "" ? src.slice(1) : `${options.staticDir}${src}`
    : posix.normalize(posix.join(posix.dirname(source), src));
  return options.files.includes(candidate);
}

/** The content-relative page a `ref` names, or `undefined` when no page matches. */
function pageTarget(page: string, options: HugoPageOptions): string | undefined {
  const path = page.split("#")[0]!;
  const candidates = [path, `${path}.md`, `${path}/index.md`];
  for (const candidate of candidates) {
    const source = posix.normalize(posix.join(options.contentDir, candidate.replace(/^\/+/, "")));
    if (options.files.includes(source)) return source.slice(options.contentDir.length + 1);
  }
  return undefined;
}

/** One page body with its supported shortcodes converted and every other form reported. */
function convertShortcodes(
  body: string,
  file: string,
  source: string,
  options: HugoPageOptions,
  bodyLine: number,
): { readonly body: string; readonly shortcodes: readonly HugoShortcode[]; readonly diagnostics: readonly Diagnostic[] } {
  const shortcodes: HugoShortcode[] = [];
  const diagnostics: Diagnostic[] = [];
  const lines: string[] = [];
  let fence: string | undefined;

  for (const [index, line] of body.split("\n").entries()) {
    const marker = /^(`{3,}|~{3,})/.exec(line.trimStart())?.[1]?.[0];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker;
      else if (marker === fence) fence = undefined;
      lines.push(line);
      continue;
    }
    if (fence !== undefined) {
      lines.push(line);
      continue;
    }

    const edits: { readonly start: number; readonly end: number; readonly text: string }[] = [];
    for (const match of line.matchAll(/\{\{([<%])([\s\S]*?)([>%])\}\}/g)) {
      const start = match.index;
      if ((line.slice(0, start).match(/`/g) ?? []).length % 2 === 1) continue;
      const open = match[1]!;
      const close = match[3]!;
      const inner = match[2]!.trim();
      const parsed = /^(\/?)([A-Za-z0-9_-]+)([\s\S]*)$/.exec(inner);
      if (parsed === null || parsed[1] === "/") continue;
      const name = parsed[2]!;
      const rest = parsed[3]!;
      const lineNumber = bodyLine + index;
      const column = start + 1;
      const endColumn = start + match[0].length;

      if ((open === "<" && close !== ">") || (open === "%" && close !== "%")) {
        diagnostics.push(finding(file, "hugo.shortcode", "warning", `shortcode \`${name}\` opens with \`{{${open}\` and closes with \`${close}}}\`; it is left as written for a person.`, lineNumber, column, endColumn));
        shortcodes.push({ name, line: lineNumber, state: "unmapped", reason: "the delimiters do not match" });
        continue;
      }

      if (name === "figure") {
        const attributes = attributesOf(rest);
        const src = attributes["src"];
        if (src === undefined || src === "") {
          diagnostics.push(finding(file, "hugo.shortcode", "warning", "shortcode `figure` has no `src`; it is left as written for a person.", lineNumber, column, endColumn));
          shortcodes.push({ name, line: lineNumber, state: "unmapped", reason: "the figure has no src" });
          continue;
        }
        if (!holdsAsset(src, source, options)) {
          diagnostics.push(
            finding(file, "hugo.asset-missing", "warning", `\`${src}\` names no file the import copies; the figure is left as written for a person.`, lineNumber, column, endColumn),
          );
          shortcodes.push({ name, line: lineNumber, state: "unmapped", reason: "the asset is missing" });
          continue;
        }
        const title = attributes["title"];
        const caption = attributes["caption"] ?? "";
        const image = title === undefined ? `![${caption}](${src})` : `![${caption}](${src} "${title}")`;
        edits.push({ start, end: start + match[0].length, text: image });
        shortcodes.push({ name, line: lineNumber, state: "mapped" });
        continue;
      }

      if (name === "ref" || name === "relref") {
        const page = pageOf(rest);
        const target = page === undefined ? undefined : pageTarget(page, options);
        if (page === undefined || target === undefined) {
          diagnostics.push(
            finding(file, "hugo.page-missing", "warning", `\`${page ?? ""}\` names no page the import copies; the shortcode is left as written for a person.`, lineNumber, column, endColumn),
          );
          shortcodes.push({ name, line: lineNumber, state: "unmapped", reason: "the page is missing" });
          continue;
        }
        const anchor = page.includes("#") ? `#${page.slice(page.indexOf("#") + 1)}` : "";
        const target_ = `/${target}${anchor}`;
        edits.push({ start, end: start + match[0].length, text: `[${target_.slice(1)}](${target_})` });
        shortcodes.push({ name, line: lineNumber, state: "mapped" });
        continue;
      }

      diagnostics.push(
        finding(file, "hugo.shortcode", "warning", `shortcode \`${name}\` has no Mizzen equivalent; it is left as written for a person.`, lineNumber, column, endColumn),
      );
      shortcodes.push({ name, line: lineNumber, state: "unmapped", reason: "no Mizzen equivalent; it is left as written for a person" });
    }

    let text = line;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
      text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
    }
    lines.push(text);
  }

  return { body: lines.join("\n"), shortcodes, diagnostics };
}

/** The generated path: the page's path under the content folder, with a section's `_index.md` as `index.md`. */
function destinationOf(source: string, contentDir: string): string {
  const relative = source.slice(contentDir.length + 1);
  return relative.slice(relative.lastIndexOf("/") + 1) === "_index.md"
    ? `${relative.slice(0, relative.lastIndexOf("/") + 1)}index.md`
    : relative;
}

/**
 * Converts one page at `source`: YAML or TOML front matter becomes the keys Mizzen reads, a supported shortcode becomes
 * Markdown, and everything else is named at its source line. A page whose front matter cannot be read keeps its bytes
 * and carries the error, so the import never half-converts it.
 */
export function convertHugoPage(
  source: string,
  contents: string,
  taxonomies: readonly HugoTaxonomy[],
  options: HugoPageOptions,
): HugoPage {
  const destination = destinationOf(source, options.contentDir);
  const block = blockOf(contents);
  if (block === undefined) {
    if (!contents.includes("{{")) return { source, destination, contents, frontMatter: [], shortcodes: [], diagnostics: [] };
    const shortcodes = convertShortcodes(contents, source, source, options, 1);
    return { source, destination, contents: shortcodes.body, frontMatter: [], shortcodes: shortcodes.shortcodes, diagnostics: shortcodes.diagnostics };
  }

  const front = convertFrontMatter(source, block, new Set(taxonomies.map((taxonomy) => taxonomy.name)));
  if (front.diagnostics.some((finding) => finding.severity === "error")) {
    return { source, destination, contents, frontMatter: front.frontMatter, shortcodes: [], diagnostics: front.diagnostics };
  }

  const shortcodes = convertShortcodes(block.body, source, source, options, block.bodyLine);
  return {
    source,
    destination,
    contents: front.contents === "" ? shortcodes.body : `---\n${front.contents}---\n${shortcodes.body}`,
    frontMatter: front.frontMatter,
    shortcodes: shortcodes.shortcodes,
    diagnostics: [...front.diagnostics, ...shortcodes.diagnostics],
  };
}
