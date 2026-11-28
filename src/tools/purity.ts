import { readFile } from "node:fs/promises";
import { extname, relative, sep } from "node:path";
import type { Diagnostic, SourcePos } from "../contracts/index.ts";
import { stripTypes } from "../render/islands.ts";
import type { ToolSource } from "./build-module.ts";

/** DOM globals a tool module must not touch, wherever they appear as a bare name. */
const DOM_GLOBALS = new Set(["document", "window", "HTMLElement", "customElements", "localStorage"]);

/** DOM members that give away a module that draws markup, flagged even as a property (`el.innerHTML`). */
const DOM_MEMBERS = new Set(["innerHTML", "insertAdjacentHTML"]);

/** Objects through which the global `fetch` is reached as a property. */
const GLOBAL_OBJECTS = new Set(["globalThis", "self", "window"]);

/** Imports of files a tool module cannot use: styles and markup. */
const MARKUP_IMPORT = /\.(?:css|html|svg)(?:[?#].*)?$/i;

/** Keywords after which a `/` starts a regular expression. */
const BEFORE_REGEX = new Set(["return", "typeof", "case", "in", "of", "delete", "void", "throw", "new", "else", "do", "yield", "await"]);

/** One finding of the scan: what was seen and where (1-based line and column in code points). */
export interface PurityFinding {
  readonly kind: "dom" | "fetch" | "import";
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly length: number;
}

const WORD_START = /[\p{ID_Start}$_]/u;
const WORD_PART = /[\p{ID_Continue}$‌‍]/u;

/**
 * Scans stripped source for DOM globals, markup members, imports of .css/.html/.svg files, and `fetch`. Comments and
 * string text are skipped, so only code is read, and positions match the original file because stripping types keeps
 * every position. It is a token scan, not a proof: a global reached through a computed name is not seen.
 * `fetch` is reported unless `network` is true.
 */
export function scanPurity(code: string, network: boolean): PurityFinding[] {
  const out: PurityFinding[] = [];
  let line = 1;
  let lineStart = 0;
  let i = 0;
  /** The last two significant tokens, for `from "x"`, `import("x")`, `a.b`, and the regex test. */
  let prev = "";
  let prev2 = "";
  const column = (index: number): number => Array.from(code.slice(lineStart, index)).length + 1;
  const push = (token: string): void => {
    prev2 = prev;
    prev = token;
  };
  const newline = (at: number): void => {
    line += 1;
    lineStart = at + 1;
  };
  /** Advances past a string literal that starts at `start`; returns its text. */
  const readString = (start: number): { readonly text: string; readonly end: number } => {
    const quote = code[start]!;
    let j = start + 1;
    let text = "";
    while (j < code.length && code[j] !== quote && code[j] !== "\n") {
      if (code[j] === "\\") {
        text += code[j + 1] ?? "";
        j += 2;
        continue;
      }
      text += code[j];
      j += 1;
    }
    return { text, end: j + 1 };
  };
  const templateDepth: number[] = [];
  let braces = 0;
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "\n") {
      newline(i);
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      while (i < code.length && code[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end < 0 ? code.length : end + 2;
      for (let j = i; j < stop; j += 1) if (code[j] === "\n") newline(j);
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const { text, end } = readString(i);
      const importing = prev === "from" || prev === "import" || (prev === "(" && prev2 === "import");
      if (importing && MARKUP_IMPORT.test(text)) out.push({ kind: "import", name: text, line, column: column(i), length: Array.from(code.slice(i, end)).length });
      i = end;
      push('"');
      continue;
    }
    if (ch === "`" || (ch === "}" && templateDepth.length > 0 && templateDepth[templateDepth.length - 1] === braces)) {
      // Template text runs to the next `${` or closing backtick; a `${` puts code back in play.
      if (ch === "}") templateDepth.pop();
      let j = i + 1;
      let inCode = false;
      while (j < code.length) {
        if (code[j] === "\\") {
          j += 2;
          continue;
        }
        if (code[j] === "\n") newline(j);
        if (code[j] === "`") {
          j += 1;
          break;
        }
        if (code[j] === "$" && code[j + 1] === "{") {
          templateDepth.push(braces);
          j += 2;
          inCode = true;
          break;
        }
        j += 1;
      }
      i = j;
      push(inCode ? "${" : "`");
      continue;
    }
    if (ch === "/" && (prev === "" || (/^[(,=:[!&|?{};+\-*%<>~^]$/.test(prev) || BEFORE_REGEX.has(prev)))) {
      let j = i + 1;
      let inClass = false;
      while (j < code.length && code[j] !== "\n") {
        if (code[j] === "\\") j += 1;
        else if (code[j] === "[") inClass = true;
        else if (code[j] === "]") inClass = false;
        else if (code[j] === "/" && !inClass) break;
        j += 1;
      }
      i = j + 1;
      while (i < code.length && WORD_PART.test(code[i]!)) i += 1;
      push("/re/");
      continue;
    }
    if (WORD_START.test(ch)) {
      let j = i + 1;
      while (j < code.length && WORD_PART.test(code[j]!)) j += 1;
      const word = code.slice(i, j);
      const viaDot = prev === ".";
      const length = Array.from(word).length;
      if (DOM_MEMBERS.has(word)) out.push({ kind: "dom", name: word, line, column: column(i), length });
      else if (DOM_GLOBALS.has(word) && !viaDot) out.push({ kind: "dom", name: word, line, column: column(i), length });
      else if (word === "fetch" && !network && (!viaDot || GLOBAL_OBJECTS.has(prev2))) out.push({ kind: "fetch", name: word, line, column: column(i), length });
      i = j;
      push(word);
      continue;
    }
    if (ch === "{") braces += 1;
    else if (ch === "}") braces -= 1;
    if (ch === "?" && code[i + 1] === "." && !isDigit(code[i + 2])) {
      i += 2;
      push(".");
      continue;
    }
    i += 1;
    push(ch);
  }
  return out;
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "9";
}

/** What checking a graph's purity needs. */
export interface CheckPurityOptions {
  /** Absolute site root; reported paths are relative to it. */
  readonly root: string;
  /** Every file of the module graph, as {@link buildToolModule} lists them. */
  readonly sources: readonly ToolSource[];
  /** True when the page declares `network: true`, so `fetch` is allowed. */
  readonly network: boolean;
  /** Packages to skip, each with a reason. */
  readonly allowImpure?: Readonly<Record<string, string>>;
  /** Used for diagnostics that have no better place. */
  readonly pos?: SourcePos;
}

/** The sentence every finding ends with. */
const HINT = "A tool module is pure logic; rendering belongs to the theme. Return data in the result and let the theme show it.";

/**
 * Scans every file of the graph, packages included, and reports `tool.not-pure` at the file, line, and column of each
 * DOM global, markup member, markup import, or `fetch` without `network: true`. A package named in `allowImpure` is skipped
 * and noted with an `info` diagnostic that carries the reason. This does not prove purity; the limits are in the design
 * note.
 */
export async function checkPurity(options: CheckPurityOptions): Promise<Diagnostic[]> {
  const out: Diagnostic[] = [];
  const allowed = options.allowImpure ?? {};
  const noted = new Set<string>();
  for (const { file, packageName } of options.sources) {
    const ext = extname(file);
    if (ext !== ".ts" && ext !== ".js" && ext !== ".mjs") continue;
    const shown = relative(options.root, file).split(sep).join("/");
    let code: string;
    try {
      const raw = (await readFile(file, "utf8")).replace(/\r\n/g, "\n");
      code = ext === ".ts" ? stripTypes(raw, shown) : raw;
    } catch {
      continue;
    }
    const findings = scanPurity(code, options.network);
    if (findings.length === 0) continue;
    if (packageName !== undefined && Object.hasOwn(allowed, packageName)) {
      if (!noted.has(packageName)) {
        noted.add(packageName);
        out.push({ id: "tool.impure-allowed", severity: "info", message: `Package "${packageName}" uses the DOM or fetch, and is allowed: ${allowed[packageName]}`, ...(options.pos === undefined ? {} : { pos: options.pos }) });
      }
      continue;
    }
    for (const found of findings) {
      const what =
        found.kind === "import"
          ? `imports "${found.name}", a style or markup file`
          : found.kind === "fetch"
            ? "calls `fetch` but the page does not declare `network: true`"
            : `uses \`${found.name}\`, which belongs to the DOM`;
      out.push({
        id: "tool.not-pure",
        severity: "error",
        message: `"${shown}" ${what}.`,
        pos: { file: shown, line: found.line, column: found.column, endLine: found.line, endColumn: found.column + found.length - 1 },
        help: found.kind === "fetch" ? "Declare `network: true` in the page's `tool:` front matter, or read a declared data file with `context.data`." : HINT,
      });
    }
  }
  return out;
}
