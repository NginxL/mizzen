/**
 * Converts the reStructuredText a Sphinx project holds into Mizzen Markdown. The conversion is textual: headings,
 * lists, literal blocks, inline roles, and the directives Sphinx documentation actually uses become their Markdown
 * equivalent; a toctree becomes a link list and the generated navigation's entries; an image or figure keeps its
 * target and alt text.
 *
 * A directive with no equivalent is never guessed at: its original lines stay on the page inside a fenced `rst` block
 * and a warning names it at its exact span. The same rule covers an option, role, reference, or substitution the
 * destination cannot express. Pages and assets keep their source paths, so the relative image links stay correct.
 */
import { posix } from "node:path";
import type { Diagnostic } from "../../contracts/index.ts";
import type { ImportBlock, ImportedPage } from "../contract.ts";
import { pageUrl } from "../mapping.ts";

/** One page a `:doc:` role or a toctree can reach. */
export interface SphinxTarget {
  /** Path relative to the source root, without `.rst`. */
  readonly docname: string;
  readonly destination: string;
  readonly title: string;
}

/** One toctree entry that resolved to a page. */
export interface SphinxToctreeEntry {
  readonly docname: string;
  readonly destination: string;
  readonly title: string;
}

/** One toctree block, kept so the importer can generate the navigation. */
export interface SphinxToctree {
  readonly line: number;
  readonly caption?: string;
  readonly hidden: boolean;
  readonly entries: readonly SphinxToctreeEntry[];
}

/** What one page's conversion produced. */
export interface SphinxPage extends ImportedPage {
  readonly blocks: readonly ImportBlock[];
  readonly diagnostics: readonly Diagnostic[];
  readonly toctrees: readonly SphinxToctree[];
}

/** The source facts a conversion needs. */
export interface SphinxPageOptions {
  /** The page path relative to the source root, ending in `.rst`. */
  readonly source: string;
  /** Its destination relative to the generated project, ending in `.md`. */
  readonly destination: string;
  /** Every regular file under the source root. */
  readonly files: ReadonlySet<string>;
  /** Every page the source holds, by docname. */
  readonly targets: ReadonlyMap<string, SphinxTarget>;
}

/** One source line with its 1-based number, so a nested body still reports its real position. */
interface Line {
  readonly text: string;
  readonly line: number;
}

/** A directive option as written. */
interface Option {
  readonly name: string;
  readonly value: string;
  readonly line: number;
  readonly column: number;
  readonly endColumn: number;
}

/** An adornment line: three or more of one punctuation character. */
const ADORNMENT = /^([=\-~^"'`#*+:])\1{2,}$/u;

/** `.. name:: argument`, the explicit markup a directive starts with. */
const DIRECTIVE = /^\.\.[ \t]+([A-Za-z][\w-]*)::(?:[ \t]*(.*))?$/u;

/** An option inside a directive: `:name:` with an optional value. */
const OPTION = /^:([A-Za-z][\w-]*):[ \t]*(.*)$/u;

/** An inline construct that needs more than a textual copy. */
const INLINE =
  /(`{2}[^`]+`{2})|(:([\w:+-]+):`([^`]+)`)|(`([^`]*?)\s*<([^>]+)>`_)|(`([^`]+)`_)|(\|([^|\n]+)\|)/gu;

/** A scheme, a protocol-relative URL, or a fragment stays as written and is never read from the source. */
const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/iu;

/** The directives that become a callout, and the four callouts Mizzen renders. */
const CALLOUTS: Readonly<Record<string, "note" | "tip" | "warning" | "danger">> = {
  note: "note",
  seealso: "note",
  admonition: "note",
  tip: "tip",
  hint: "tip",
  warning: "warning",
  caution: "warning",
  attention: "warning",
  important: "warning",
  danger: "danger",
  error: "danger",
};

/** A quoted attribute value. */
function quoted(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

/** A Markdown link target that keeps a space or parenthesis from ending the link early. */
function linkTarget(target: string): string {
  return /[\s()]/u.test(target) ? `<${target}>` : target;
}

/** Alt text that a `]` cannot close early. */
function altText(value: string): string {
  return value.replace(/\\/gu, "\\\\").replace(/\r?\n/gu, " ").replace(/\]/gu, "\\]");
}

function indentOf(text: string): number {
  return /^[ \t]*/u.exec(text)?.[0].length ?? 0;
}

/** The body without the indentation its least-indented line carries, with blank lines at both ends trimmed. */
function dedent(lines: readonly Line[]): Line[] {
  const body = [...lines];
  while (body[0]?.text.trim() === "") body.shift();
  while (body[body.length - 1]?.text.trim() === "") body.pop();
  const widths = body.filter((line) => line.text.trim() !== "").map((line) => indentOf(line.text));
  const cut = widths.length === 0 ? 0 : Math.min(...widths);
  return body.map((line) => ({ text: line.text.slice(cut), line: line.line }));
}

/** A fence longer than any backtick run in the body, so the body never closes it early. */
function fenceFor(lines: readonly string[]): string {
  const longest = Math.max(0, ...lines.map((text) => (/`+/gu.exec(text)?.[0].length ?? 0)));
  return "`".repeat(Math.max(3, longest + 1));
}

/** The page path a docname names, without the `.rst` suffix. */
export function sphinxDocname(path: string): string {
  return path.replace(/\.rst$/iu, "");
}

/** The destination of a Sphinx page: the same path ending in `.md`. */
export function sphinxDestination(path: string): string {
  return path.replace(/\.rst$/iu, ".md");
}

/** A page title: its first heading, or its file name with `-` and `_` read as spaces. */
export function sphinxTitle(rst: string, path: string): string {
  const lines = rst.split(/\r?\n/u);
  for (let index = 0; index + 1 < lines.length; index += 1) {
    const text = (lines[index] ?? "").trim();
    const underline = ADORNMENT.exec(lines[index + 1] ?? "");
    if (text !== "" && indentOf(lines[index] ?? "") === 0 && underline !== null && (lines[index + 1] ?? "").length >= text.length) {
      return text;
    }
  }
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.rst$/iu, "");
  return (name === "" ? path : name).replace(/[-_]+/gu, " ");
}

/** A docname resolved from a page: a leading `/` names the source root, anything else its own folder. */
function resolveDocname(fromDocname: string, name: string): string {
  const clean = name.replace(/\.rst$/iu, "").replace(/^\/+/u, "").replace(/\/+$/u, "");
  return name.startsWith("/") ? posix.normalize(clean) : posix.normalize(posix.join(posix.dirname(fromDocname), clean));
}

/** A local asset path relative to the source root, or `undefined` when it leaves it. */
function assetPath(fromDocname: string, target: string): string | undefined {
  const path = target.startsWith("/")
    ? posix.normalize(target.slice(1))
    : posix.normalize(posix.join(posix.dirname(fromDocname), target));
  return path === "" || path === ".." || path.startsWith("../") || path.startsWith("/") ? undefined : path;
}

/** `Title <docname>` or a bare `docname`. */
function targetOf(value: string): { title?: string; name: string } {
  const written = /^(.*?)\s*<([^<>]+)>$/u.exec(value);
  if (written === null) return { name: value.trim() };
  const title = (written[1] ?? "").trim();
  return { ...(title === "" ? {} : { title }), name: (written[2] ?? "").trim() };
}

/** Converts one page. Every span it reports is relative to the source root. */
export function convertSphinxPage(rst: string, options: SphinxPageOptions): SphinxPage {
  const blocks: ImportBlock[] = [];
  const diagnostics: Diagnostic[] = [];
  const toctrees: SphinxToctree[] = [];
  const warned = new Set<string>();
  const levels = new Map<string, number>();
  const docname = sphinxDocname(options.source);

  const warn = (id: string, message: string, line: number, column: number, endLine = line, endColumn = column): void => {
    const key = `${id}:${line}`;
    if (warned.has(key)) return;
    warned.add(key);
    diagnostics.push({ id, severity: "warning", message, pos: { file: options.source, line, column, endLine, endColumn } });
  };

  const inline = (text: string, line: number): string =>
    text.replace(INLINE, (match, ...captures: unknown[]): string => {
      const offset = captures[captures.length - 2] as number;
      const column = offset + 1;
      const endColumn = offset + match.length;
      const literal = captures[0] as string | undefined;
      const role = captures[1] as string | undefined;
      const roleName = captures[2] as string | undefined;
      const roleBody = captures[3] as string | undefined;
      const link = captures[4] as string | undefined;
      const linkText = captures[5] as string | undefined;
      const linkHref = captures[6] as string | undefined;
      const reference = captures[7] as string | undefined;
      const referenceText = captures[8] as string | undefined;
      const substitution = captures[9] as string | undefined;
      const substitutionName = captures[10] as string | undefined;

      if (literal !== undefined) return `\`${literal.slice(2, -2)}\``;
      if (role !== undefined && roleName !== undefined && roleBody !== undefined) {
        if (roleName === "doc") {
          const target = targetOf(roleBody);
          const page = options.targets.get(resolveDocname(docname, target.name));
          if (page === undefined) {
            warn("import.doc-missing", `:doc: role \`${roleBody}\` names no page in the source; its text is kept.`, line, column, line, endColumn);
            return target.title ?? target.name;
          }
          return `[${target.title ?? page.title}](${pageUrl(page.destination)})`;
        }
        warn("import.role-unsupported", `role \`:${roleName}:\` has no destination equivalent; its text is kept as code.`, line, column, line, endColumn);
        return `\`${roleBody.replace(/\\/gu, "\\\\").replace(/`/gu, "\\`")}\``;
      }
      if (link !== undefined && linkHref !== undefined) return `[${linkText === "" || linkText === undefined ? linkHref : linkText}](${linkTarget(linkHref)})`;
      if (reference !== undefined) {
        warn("import.reference-unsupported", `reference ${match} names a target this import cannot resolve; its text is kept.`, line, column, line, endColumn);
        return referenceText ?? "";
      }
      if (substitution !== undefined) {
        warn("import.substitution", `substitution ${match} is not resolved; its name is kept.`, line, column, line, endColumn);
        return substitutionName ?? "";
      }
      return match;
    });

  const convert = (source: readonly Line[]): string[] => {
    const out: string[] = [];
    const emit = (text: string): void => {
      if (text === "" && (out.length === 0 || out[out.length - 1] === "")) return;
      out.push(text);
    };
    const emitFence = (text: string[], language = ""): void => {
      const fence = fenceFor(text);
      emit(`${fence}${language}`);
      for (const entry of text) emit(entry);
      emit(fence);
    };

    /** The indented block after `start`, dedented, with the line after it. */
    const blockAt = (start: number): { body: Line[]; next: number; indent: number } => {
      let cursor = start;
      while (cursor < source.length && (source[cursor]?.text.trim() ?? "") === "") cursor += 1;
      const first = source[cursor];
      if (first === undefined || indentOf(first.text) === 0) return { body: [], next: start, indent: 0 };
      const indent = indentOf(first.text);
      const body: Line[] = [];
      let index = cursor;
      while (index < source.length) {
        const text = source[index]?.text ?? "";
        if (text.trim() === "") {
          body.push(source[index]!);
          index += 1;
          continue;
        }
        if (indentOf(text) < indent) break;
        body.push(source[index]!);
        index += 1;
      }
      return { body: dedent(body), next: index, indent };
    };

    /** Warns for every option a directive does not convert. */
    const checkOptions = (name: string, written: readonly Option[], allowed: ReadonlySet<string>): void => {
      for (const option of written) {
        if (allowed.has(option.name)) continue;
        warn(
          "import.directive-option",
          `option \`:${option.name}:\` on \`${name}\` has no destination equivalent; review it by hand.`,
          option.line,
          option.column,
          option.line,
          option.endColumn,
        );
      }
    };

    const toctreeOf = (written: readonly Option[], body: readonly Line[], line: number, indent: number): void => {
      const allowedOptions = new Set(["maxdepth", "caption", "hidden", "titlesonly", "name", "glob"]);
      checkOptions("toctree", written, allowedOptions);
      const caption = written.find((option) => option.name === "caption")?.value;
      const hidden = written.some((option) => option.name === "hidden");
      const entries: SphinxToctreeEntry[] = [];
      for (const entry of body) {
        const text = entry.text.trim();
        if (text === "") continue;
        const column = indent + indentOf(entry.text) + 1;
        const endColumn = column + text.length - 1;
        if (/[?*]/u.test(text)) {
          warn("import.toctree-glob", `toctree entry \`${text}\` is a glob, which this import does not expand; list its pages by hand.`, entry.line, column, entry.line, endColumn);
          continue;
        }
        const target = targetOf(text);
        if (target.name === "self") continue;
        const targetDocname = resolveDocname(docname, target.name);
        const page = options.targets.get(targetDocname);
        if (page === undefined) {
          warn("import.toctree-missing", `toctree entry \`${target.name}\` names no reStructuredText page in the source.`, entry.line, column, entry.line, endColumn);
          continue;
        }
        entries.push({ docname: targetDocname, destination: page.destination, title: target.title ?? page.title });
      }
      if (!hidden) {
        if (caption !== undefined && caption !== "" && entries.length > 0) {
          emit(`**${inline(caption, line)}**`);
          emit("");
        }
        for (const entry of entries) emit(`- [${entry.title}](${pageUrl(entry.destination)})`);
      }
      toctrees.push({ line, ...(caption === undefined ? {} : { caption }), hidden, entries });
      blocks.push({ line, status: "full" });
    };

    for (let index = 0; index < source.length; index += 1) {
      const current = source[index] ?? { text: "", line: 1 };
      const text = current.text;
      const line = current.line;

      if (text.trim() === "") {
        emit("");
        continue;
      }

      const directive = indentOf(text) === 0 ? DIRECTIVE.exec(text) : null;
      const comment = indentOf(text) === 0 && directive === null && /^\.\.(?:[ \t]|$)/u.test(text);
      if (comment) {
        index = blockAt(index + 1).next - 1;
        continue;
      }

      if (directive !== null) {
        const name = directive[1] ?? "";
        const argument = (directive[2] ?? "").trim();
        const { body, next, indent } = blockAt(index + 1);
        const written: Option[] = [];
        let cursor = 0;
        while (cursor < body.length) {
          const candidate = body[cursor]!;
          if (candidate.text.trim() === "") {
            cursor += 1;
            continue;
          }
          const option = OPTION.exec(candidate.text);
          if (option === null) break;
          written.push({
            name: option[1] ?? "",
            value: (option[2] ?? "").trim(),
            line: candidate.line,
            column: indent + indentOf(candidate.text) + 1,
            endColumn: indent + candidate.text.length,
          });
          cursor += 1;
        }
        const content = body.slice(cursor);
        const last = body[body.length - 1];
        const endLine = last?.line ?? line;
        const endColumn = last === undefined ? text.trimEnd().length : indent + last.text.length;

        const callout = CALLOUTS[name];
        if (callout !== undefined) {
          const title = name === "admonition" ? argument : "";
          const first = name === "admonition" ? [] : argument === "" ? [] : [{ text: argument, line }];
          emit(`:::${callout}${title === "" ? "" : `{title=${quoted(title)}}`}`);
          for (const converted of convert([...first, ...content])) emit(converted);
          emit(":::");
          blocks.push({ line, status: "full" });
        } else if (name === "code" || name === "code-block") {
          checkOptions(name, written, new Set());
          const language = /^[A-Za-z0-9_+.#-]+$/u.exec(argument)?.[0] ?? "";
          emitFence(content.map((entry) => entry.text), language);
          blocks.push({ line, status: "full" });
        } else if (name === "toctree") {
          toctreeOf(written, content, line, indent);
        } else if (name === "image" || name === "figure") {
          checkOptions(name, written, new Set(["alt"]));
          const target = argument;
          const alt = written.find((option) => option.name === "alt")?.value ?? target;
          if (target === "") {
            warn("import.directive-unsupported", `directive \`${name}\` has no target; its source is kept as a code block.`, line, 1, endLine, endColumn);
            emitFence([text, ...body.map((entry) => entry.text)], "rst");
          } else {
            if (!EXTERNAL.test(target)) {
              const path = assetPath(docname, target);
              if (path === undefined || !options.files.has(path)) {
                warn("import.asset-missing", `image \`${target}\` names no file in the source; the reference stays as written.`, line, 1, line, text.trimEnd().length);
              }
            }
            const image = `![${altText(alt)}](${linkTarget(target)})`;
            const caption = content.filter((entry) => entry.text.trim() !== "").map((entry) => entry.text.trim()).join(" ");
            if (name === "figure") {
              emit(`:::figure${caption === "" ? "" : `{caption=${quoted(caption)}}`}`);
              emit(image);
              emit(":::");
            } else {
              emit(image);
            }
            blocks.push({ line, status: "full" });
          }
        } else {
          warn(
            "import.directive-unsupported",
            `directive \`${name}\` has no destination equivalent; its source is kept as a code block.`,
            line,
            indentOf(text) + 1,
            endLine,
            endColumn,
          );
          emitFence([text, ...body.map((entry) => entry.text)], "rst");
        }

        index = Math.max(index, next - 1);
        emit("");
        continue;
      }

      const overline = indentOf(text) === 0 ? ADORNMENT.exec(text)?.[1] : undefined;
      const headingText = source[index + 1]?.text ?? "";
      const underOverline = source[index + 2]?.text ?? "";
      if (
        overline !== undefined &&
        headingText.trim() !== "" &&
        indentOf(headingText) === 0 &&
        ADORNMENT.exec(underOverline)?.[1] === overline
      ) {
        if (!levels.has(overline)) levels.set(overline, levels.size + 1);
        emit(`${"#".repeat(Math.min(levels.get(overline) ?? 1, 6))} ${inline(headingText.trim(), source[index + 1]?.line ?? line)}`);
        index += 2;
        continue;
      }

      const underline = ADORNMENT.exec(source[index + 1]?.text ?? "");
      if (indentOf(text) === 0 && underline !== null && (source[index + 1]?.text ?? "").length >= text.trim().length) {
        const character = underline[1] ?? "=";
        if (!levels.has(character)) levels.set(character, levels.size + 1);
        emit(`${"#".repeat(Math.min(levels.get(character) ?? 1, 6))} ${inline(text.trim(), line)}`);
        index += 1;
        continue;
      }

      if (
        indentOf(text) === 0 &&
        ADORNMENT.test(text) &&
        (index === 0 || (source[index - 1]?.text.trim() ?? "") === "") &&
        (source[index + 1]?.text.trim() ?? "") === ""
      ) {
        emit("---");
        continue;
      }

      const literal = text.trimEnd();
      if (literal === "::" || literal.endsWith("::")) {
        if (literal !== "::") emit(inline(`${literal.slice(0, -2)}:`, line));
        const { body, next } = blockAt(index + 1);
        if (body.length > 0) {
          emitFence(body.map((entry) => entry.text));
          index = next - 1;
        }
        emit("");
        continue;
      }

      if (indentOf(text) > 0) {
        const quotedBlock: Line[] = [];
        let cursor = index;
        while (cursor < source.length) {
          const candidate = source[cursor]?.text ?? "";
          if (candidate.trim() === "") {
            quotedBlock.push(source[cursor]!);
            cursor += 1;
            continue;
          }
          if (indentOf(candidate) === 0) break;
          quotedBlock.push(source[cursor]!);
          cursor += 1;
        }
        for (const entry of dedent(quotedBlock)) emit(entry.text === "" ? ">" : `> ${inline(entry.text, entry.line)}`);
        index = cursor - 1;
        continue;
      }

      const numbered = text
        .replace(/^([ \t]*)[*+]([ \t]+)/u, "$1-$2")
        .replace(/^([ \t]*)#\.([ \t]+)/u, (_match, indent: string, space: string) => `${indent}1.${space}`)
        .replace(/^([ \t]*)\((\d+)\)([ \t]+)/u, "$1$2.$3");
      emit(inline(numbered, line));
    }
    return out;
  };

  const out = convert(rst.split(/\r?\n/u).map((text, index) => ({ text, line: index + 1 })));
  while (out[out.length - 1] === "") out.pop();
  const kept = blocks.filter(
    (block) => !diagnostics.some((finding) => finding.pos?.file === options.source && finding.pos.line === block.line),
  );
  return {
    source: options.source,
    destination: options.destination,
    contents: `${out.join("\n").replace(/\n+$/u, "")}\n`,
    blocks: kept,
    diagnostics,
    toctrees,
  };
}
