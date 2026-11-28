/** The flag that keeps a heading out of the table of contents, written `{.no-toc}` or `{#id .no-toc}`. */
export const NO_TOC = "no-toc";

/** A trailing attribute block: one or more `#id` or `.flag` tokens in braces, at the end of the heading text. */
const BLOCK = /^(.*?)\s*\{((?:[#.][^\s{}]+)(?:\s+[#.][^\s{}]+)*)\}$/su;

/** What a heading's trailing attribute block says. */
export interface HeadingAttrs {
  /** The heading text without the block. */
  readonly text: string;
  /** The explicit `#id`, when the block has one. */
  readonly id: string | undefined;
  /** True when the block carries `.no-toc`. */
  readonly noToc: boolean;
}

/** The result of reading a heading's trailing text. */
export type HeadingAttrsResult =
  | { readonly kind: "none" }
  | { readonly kind: "attrs"; readonly attrs: HeadingAttrs }
  | { readonly kind: "unknown"; readonly flags: readonly string[] };

/**
 * Reads the trailing `{#id}`, `{.no-toc}`, or `{#id .no-toc}` block of a heading's text. A block with a flag the
 * engine does not know is `unknown`: the caller leaves it as literal text and reports the flags. Text with no block
 * is `none`.
 */
export function readHeadingAttrs(value: string): HeadingAttrsResult {
  const match = BLOCK.exec(value);
  if (match === null) return { kind: "none" };
  let id: string | undefined;
  let noToc = false;
  const unknown: string[] = [];
  for (const token of (match[2] ?? "").split(/\s+/u)) {
    if (token.startsWith("#")) id ??= token.slice(1);
    else if (token.slice(1) === NO_TOC) noToc = true;
    else unknown.push(token);
  }
  if (unknown.length > 0) return { kind: "unknown", flags: unknown };
  return { kind: "attrs", attrs: { text: match[1] ?? "", id, noToc } };
}

const ATX = /^( {0,3}#{1,6}[ \t]+)(.*?)([ \t]*#*[ \t]*)$/u;
const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/u;
const FENCE = /^ {0,3}(`{3,}|~{3,})/u;

/** The heading text `{#id}` leaves behind in a twin: the flag goes, an id stays so the heading keeps its anchor. */
function twinText(value: string): string | undefined {
  const read = readHeadingAttrs(value);
  if (read.kind !== "attrs" || !read.attrs.noToc) return undefined;
  const { text, id } = read.attrs;
  return id === undefined ? text : `${text} {#${id}}`;
}

/**
 * Removes the `.no-toc` flag from the headings of a Markdown body, so the Markdown twin and the text built from it
 * carry no flag. A heading's `{#id}` stays, as it does for every heading; fenced code is left alone. A body with no
 * flag comes back as the same string.
 */
export function stripHeadingFlags(markdown: string): string {
  if (!markdown.includes(NO_TOC)) return markdown;
  const lines = markdown.split("\n");
  let fence: string | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const open = FENCE.exec(line);
    if (fence !== undefined) {
      if (open !== null && open[1]?.[0] === fence[0] && (open[1]?.length ?? 0) >= fence.length && /^ {0,3}[`~]+\s*$/u.test(line)) {
        fence = undefined;
      }
      continue;
    }
    if (open !== null) {
      fence = open[1];
      continue;
    }
    const cr = line.endsWith("\r") ? "\r" : "";
    const bare = cr === "" ? line : line.slice(0, -1);
    const atx = ATX.exec(bare);
    if (atx !== null) {
      const text = twinText(atx[2] ?? "");
      if (text !== undefined) lines[i] = `${atx[1]}${text}${atx[3] ?? ""}${cr}`;
    } else if (bare.trim() !== "" && SETEXT.test((lines[i + 1] ?? "").replace(/\r$/u, ""))) {
      const text = twinText(bare.trimEnd());
      if (text !== undefined) lines[i] = `${text}${cr}`;
    }
  }
  return lines.join("\n");
}
