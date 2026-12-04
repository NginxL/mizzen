/**
 * Parses the Docsify shell as data. `index.html` writes `window.$docsify = { … }`; this module reads that object literal
 * with a small tokenizer and literal parser, never executes it, and returns the name, homepage, sidebar, cover, navbar,
 * router mode, aliases, and plugins with the line each is written on. A key the import cannot carry, or a plugin that
 * runs in the browser, is named with its position instead of being dropped.
 */
import type {
  Diagnostic,
  DocsifyAlias,
  DocsifyConfiguration,
  DocsifyConfigurationResult,
  DocsifyPlugin,
  DocsifyRouterMode,
  DocsifySetting,
  SourcePos,
} from "../../contracts/index.ts";

/** The shell file every Docsify site reads its configuration from. */
export const DOCSIFY_SHELL = "index.html";

/** The sidebar, cover, and navbar files Docsify loads by default. */
export const DOCSIFY_FILES = { sidebar: "_sidebar.md", coverpage: "_coverpage.md", navbar: "_navbar.md" } as const;

/** One parsed literal: an object, a list, a scalar, or a JavaScript expression the parser kept as written. */
interface Literal {
  readonly kind: "object" | "array" | "string" | "boolean" | "number" | "null" | "expression";
  readonly line: number;
  readonly column: number;
  readonly value?: string | boolean | number;
  readonly fields?: readonly Field[];
  readonly items?: readonly Literal[];
  /** The tokens of an expression, joined, for a function, an identifier, or a call. */
  readonly text?: string;
}

interface Field {
  readonly key: string;
  /** 1-based line of the key. */
  readonly line: number;
  readonly value: Literal;
}

type TokenKind = "punct" | "string" | "word" | "number" | "expression";

interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  readonly value?: string;
  readonly line: number;
  readonly column: number;
}

/** A position at one line and column of the shell. */
function at(file: string, line: number, column = 1, endColumn = column): SourcePos {
  return { file, line, column, endLine: line, endColumn };
}

/** A diagnostic with a stable id and one sentence. */
function finding(
  file: string,
  id: string,
  severity: "error" | "warning",
  message: string,
  line: number,
  column = 1,
): Diagnostic {
  return { id, severity, message, pos: at(file, line, column) };
}

/** Decodes the escapes a JavaScript string literal can hold. */
function unescape(text: string): string {
  return text.replace(/\\(.)/g, (_, escaped: string) => {
    if (escaped === "n") return "\n";
    if (escaped === "t") return "\t";
    if (escaped === "r") return "\r";
    return escaped;
  });
}

/** Splits the object literal at `start` into tokens, with positions counted from the shell's start. */
function tokenize(text: string, start: number, end: number, baseLine: number, baseColumn: number): Token[] {
  const tokens: Token[] = [];
  let line = baseLine;
  let column = baseColumn;
  const advance = (count = 1): void => {
    for (let step = 0; step < count; step++) column++;
  };
  let atIndex = start;
  while (atIndex < end) {
    const char = text[atIndex]!;
    if (char === "\n") {
      line++;
      column = 1;
      atIndex++;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r") {
      advance();
      atIndex++;
      continue;
    }
    if (char === "/" && text[atIndex + 1] === "/") {
      while (atIndex < end && text[atIndex] !== "\n") {
        advance();
        atIndex++;
      }
      continue;
    }
    if (char === "/" && text[atIndex + 1] === "*") {
      atIndex += 2;
      advance(2);
      while (atIndex < end && !(text[atIndex] === "*" && text[atIndex + 1] === "/")) {
        if (text[atIndex] === "\n") {
          line++;
          column = 1;
        } else advance();
        atIndex++;
      }
      atIndex += 2;
      advance(2);
      continue;
    }
    const tokenLine = line;
    const tokenColumn = column;
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      let value = "";
      atIndex++;
      advance();
      while (atIndex < end && text[atIndex] !== quote) {
        if (text[atIndex] === "\\" && atIndex + 1 < end) {
          value += unescape(text.slice(atIndex, atIndex + 2));
          atIndex += 2;
          advance(2);
          continue;
        }
        if (text[atIndex] === "\n") {
          value += "\n";
          line++;
          column = 1;
          atIndex++;
          continue;
        }
        value += text[atIndex];
        atIndex++;
        advance();
      }
      atIndex++;
      advance();
      tokens.push({ kind: "string", text: value, value, line: tokenLine, column: tokenColumn });
      continue;
    }
    if (/[0-9]/.test(char) || (char === "-" && /[0-9]/.test(text[atIndex + 1] ?? ""))) {
      let number = char;
      atIndex++;
      advance();
      while (atIndex < end && /[0-9._]/.test(text[atIndex]!)) {
        number += text[atIndex];
        atIndex++;
        advance();
      }
      tokens.push({ kind: "number", text: number, line: tokenLine, column: tokenColumn });
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      let word = char;
      atIndex++;
      advance();
      while (atIndex < end && /[A-Za-z0-9_$.-]/.test(text[atIndex]!)) {
        word += text[atIndex];
        atIndex++;
        advance();
      }
      tokens.push({ kind: "word", text: word, line: tokenLine, column: tokenColumn });
      continue;
    }
    tokens.push({ kind: "punct", text: char, line: tokenLine, column: tokenColumn });
    atIndex++;
    advance();
  }
  return tokens;
}

/** A cursor over the token list. */
interface Cursor {
  readonly tokens: readonly Token[];
  at: number;
}

/** A parse error at the token that could not be read. */
interface ParseError {
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

const EXPRESSION_STOPS = new Set([",", "]", "}"]);
const OPENERS = new Set(["(", "[", "{"]);
const CLOSERS = new Set([")", "]", "}"]);

/** Reads an expression token by token until the value that holds it ends. */
function expression(cursor: Cursor, stopAt: ReadonlySet<string>): Literal {
  const first = cursor.tokens[cursor.at];
  if (first === undefined) return { kind: "expression", line: 1, column: 1, text: "" };
  let depth = 0;
  const parts: string[] = [];
  while (cursor.at < cursor.tokens.length) {
    const token = cursor.tokens[cursor.at]!;
    if (depth === 0 && stopAt.has(token.text)) break;
    if (token.kind === "punct" && OPENERS.has(token.text)) depth++;
    if (token.kind === "punct" && CLOSERS.has(token.text)) {
      if (depth === 0) break;
      depth--;
    }
    parts.push(token.kind === "string" ? JSON.stringify(token.value ?? "") : token.text);
    cursor.at++;
  }
  return { kind: "expression", line: first.line, column: first.column, text: parts.join(" ") };
}

/** Reads one value: an object, a list, a scalar, or an expression. */
function value(cursor: Cursor): Literal {
  const token = cursor.tokens[cursor.at];
  if (token === undefined) throw { line: 1, column: 1, message: "the configuration ends before a value." } satisfies ParseError;
  if (token.kind === "punct" && token.text === "{") {
    cursor.at++;
    const fields: Field[] = [];
    while (cursor.at < cursor.tokens.length) {
      const next = cursor.tokens[cursor.at]!;
      if (next.kind === "punct" && next.text === "}") {
        cursor.at++;
        return { kind: "object", line: token.line, column: token.column, fields };
      }
      if (next.kind !== "string" && next.kind !== "word") {
        throw { line: next.line, column: next.column, message: "an object key must be a name or a string." } satisfies ParseError;
      }
      cursor.at++;
      const colon = cursor.tokens[cursor.at];
      if (colon === undefined || colon.kind !== "punct" || colon.text !== ":") {
        throw { line: next.line, column: next.column, message: `\`${next.text}\` has no value.` } satisfies ParseError;
      }
      cursor.at++;
      const entry = value(cursor);
      fields.push({ key: next.kind === "string" ? (next.value ?? next.text) : next.text, line: next.line, value: entry });
      const separator = cursor.tokens[cursor.at];
      if (separator !== undefined && separator.kind === "punct" && separator.text === ",") cursor.at++;
    }
    throw { line: token.line, column: token.column, message: "the configuration object is not closed." } satisfies ParseError;
  }
  if (token.kind === "punct" && token.text === "[") {
    cursor.at++;
    const items: Literal[] = [];
    while (cursor.at < cursor.tokens.length) {
      const next = cursor.tokens[cursor.at]!;
      if (next.kind === "punct" && next.text === "]") {
        cursor.at++;
        return { kind: "array", line: token.line, column: token.column, items };
      }
      items.push(value(cursor));
      const separator = cursor.tokens[cursor.at];
      if (separator !== undefined && separator.kind === "punct" && separator.text === ",") cursor.at++;
    }
    throw { line: token.line, column: token.column, message: "the configuration list is not closed." } satisfies ParseError;
  }
  if (token.kind === "string") {
    cursor.at++;
    return { kind: "string", line: token.line, column: token.column, value: token.value ?? token.text };
  }
  if (token.kind === "number") {
    cursor.at++;
    return { kind: "number", line: token.line, column: token.column, value: Number(token.text) };
  }
  if (token.kind === "word") {
    if (token.text === "true" || token.text === "false") {
      cursor.at++;
      return { kind: "boolean", line: token.line, column: token.column, value: token.text === "true" };
    }
    if (token.text === "null" || token.text === "undefined") {
      cursor.at++;
      return { kind: "null", line: token.line, column: token.column };
    }
    return expression(cursor, EXPRESSION_STOPS);
  }
  return expression(cursor, EXPRESSION_STOPS);
}

/** The object literal's field, with the last duplicate winning as in JavaScript. */
function field(node: Literal, key: string): Literal | undefined {
  const entry = (node.fields ?? []).filter((candidate) => candidate.key === key).at(-1);
  return entry?.value;
}

/** The string value of a field, when it is a string. */
function textField(node: Literal, key: string): string | undefined {
  const entry = field(node, key);
  return entry?.kind === "string" ? String(entry.value) : undefined;
}

/** The name of a plugin literal: its identifier, its string, or its first code word. */
function pluginName(item: Literal): string {
  if (item.kind === "string") return String(item.value);
  const text = item.text ?? "";
  const word = /^[A-Za-z_$][\w$]*/.exec(text)?.[0];
  return word ?? (text === "" ? "plugin" : text);
}

/** A path inside the source, or `undefined` for an absolute path or one that leaves the root. */
function sourcePath(path: string): string | undefined {
  const clean = path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
  if (clean === "" || clean.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) return undefined;
  return clean;
}

/** The option that names a default Docsify file: `true`, `false`, or a path. */
function optionalFile(
  shell: Literal,
  key: string,
  fallback: string,
  id: string,
  file: string,
  diagnostics: Diagnostic[],
): string | undefined {
  const entry = field(shell, key);
  if (entry === undefined) return undefined;
  if (entry.kind === "boolean") return entry.value === true ? fallback : undefined;
  if (entry.kind === "string") {
    const path = sourcePath(String(entry.value));
    if (path === undefined) {
      diagnostics.push(finding(file, id, "error", `\`${key}\` is not a relative path inside the source.`, entry.line, entry.column));
      return undefined;
    }
    return path;
  }
  diagnostics.push(finding(file, id, "warning", `\`${key}\` is not a path, so the import loads no file for it.`, entry.line, entry.column));
  return undefined;
}

/** Finds the `window.$docsify = {` object and its closing brace, or the line that writes it. */
function shellObject(text: string): { start: number; end: number; line: number; column: number } | undefined {
  const match = /window\.\$docsify\s*=\s*\{/.exec(text);
  if (match === null) return undefined;
  const start = match.index + match[0].length - 1;
  const line = text.slice(0, start).split("\n").length;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const column = start - lineStart + 1;
  let depth = 0;
  for (let index = start; index < text.length; index++) {
    const char = text[index]!;
    if (char === '"' || char === "'" || char === "`") {
      const quote = char;
      index++;
      while (index < text.length && text[index] !== quote) {
        if (text[index] === "\\") index++;
        index++;
      }
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index++;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index++;
      index++;
      continue;
    }
    if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (depth === 0) return { start, end: index + 1, line, column };
    }
  }
  return undefined;
}

/** Every plugin script the shell loads, with the line of its `src`. */
function pluginScripts(text: string): DocsifyPlugin[] {
  const found: DocsifyPlugin[] = [];
  for (const match of text.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/giu)) {
    const src = match[1]!;
    const at = match.index ?? 0;
    const line = text.slice(0, at).split("\n").length;
    const name =
      /plugins?\/([^/?#]+?)(?:\.min)?\.js/iu.exec(src)?.[1] ?? /docsify-([a-z0-9-]+?)(?:\.min)?\.js/iu.exec(src)?.[1];
    if (name === undefined || !/docsify|plugins?\//iu.test(src)) continue;
    found.push({ name, line });
  }
  return found;
}

/**
 * Reads the shell's `window.$docsify` object as data. A shell without the object is an error; a malformed object is an
 * error at the token that could not be read; a setting the import cannot carry is a warning at its key.
 */
export function readDocsifyConfigurationOf(file: string, text: string): DocsifyConfigurationResult {
  const object = shellObject(text);
  if (object === undefined) {
    return {
      diagnostics: [
        finding(file, "docsify.config-missing", "error", `${file} has no \`window.$docsify = { … }\` configuration.`, 1),
      ],
    };
  }

  let shell: Literal;
  try {
    const tokens = tokenize(text, object.start, object.end, object.line, object.column);
    const cursor: Cursor = { tokens, at: 0 };
    shell = value(cursor);
  } catch (error) {
    const failure = error as ParseError;
    return {
      diagnostics: [
        finding(file, "docsify.config-invalid", "error", `the Docsify configuration is not a readable object: ${failure.message}`, failure.line, failure.column),
      ],
    };
  }
  if (shell.kind !== "object") {
    return {
      diagnostics: [finding(file, "docsify.config-invalid", "error", "`window.$docsify` must be an object.", shell.line, shell.column)],
    };
  }

  const diagnostics: Diagnostic[] = [];
  const settings: DocsifySetting[] = [];
  const aliases: DocsifyAlias[] = [];
  const plugins: DocsifyPlugin[] = [];
  let name: string | undefined;
  let homepage = "README.md";
  let sidebar: string | undefined;
  let coverpage: string | undefined;
  let navbar: string | undefined;
  let routerMode: DocsifyRouterMode = "hash";

  const supported = (key: string, line: number): void => {
    settings.push({ key, line, state: "supported" });
  };
  const unsupported = (key: string, line: number, reason: string): void => {
    settings.push({ key, line, state: "unsupported", reason });
    diagnostics.push(finding(file, "docsify.setting", "warning", `\`${key}\` has no Docsify import equivalent: ${reason}.`, line));
  };

  for (const entry of shell.fields ?? []) {
    const node = entry.value;
    const key = entry.key;
    const line = entry.line;
    if (key === "name") {
      if (node.kind === "string" && String(node.value).trim() !== "") {
        name = String(node.value);
        supported(key, line);
      } else unsupported(key, line, "the value is not a name");
      continue;
    }
    if (key === "homepage") {
      if (node.kind === "string") {
        const path = sourcePath(String(node.value));
        if (path === undefined) {
          diagnostics.push(finding(file, "docsify.config-path", "error", "`homepage` is not a path inside the source.", line, node.column));
          unsupported(key, line, "the path is not inside the source");
        } else {
          homepage = path;
          supported(key, line);
        }
      } else unsupported(key, line, "the value is not a path");
      continue;
    }
    if (key === "loadSidebar" || key === "coverpage" || key === "loadNavbar") {
      const fallback = key === "loadSidebar" ? DOCSIFY_FILES.sidebar : key === "coverpage" ? DOCSIFY_FILES.coverpage : DOCSIFY_FILES.navbar;
      const path = optionalFile(shell, key, fallback, "docsify.config-path", file, diagnostics);
      if (key === "loadSidebar") sidebar = path;
      else if (key === "coverpage") coverpage = path;
      else navbar = path;
      if (path === undefined && node.kind !== "boolean" && node.kind !== "string") unsupported(key, line, "the value is not a path");
      else supported(key, line);
      continue;
    }
    if (key === "routerMode") {
      if (node.kind === "string" && (node.value === "hash" || node.value === "history")) {
        routerMode = node.value;
        supported(key, line);
      } else {
        diagnostics.push(finding(file, "docsify.setting", "warning", "`routerMode` is not `hash` or `history`; the import writes path URLs.", line));
        unsupported(key, line, "the import writes path URLs");
      }
      continue;
    }
    if (key === "basePath") {
      supported(key, line);
      continue;
    }
    if (key === "alias") {
      supported(key, line);
      if (node.kind !== "object") {
        diagnostics.push(finding(file, "docsify.alias", "warning", "`alias` is not an object of route pairs.", line));
        continue;
      }
      for (const alias of node.fields ?? []) {
        const target = alias.value;
        const from = alias.key;
        if (!from.startsWith("/") || /[()*?]/u.test(from)) {
          diagnostics.push(finding(file, "docsify.alias", "warning", `alias \`${from}\` is not a plain route; the import keeps no redirect for it.`, alias.line));
          continue;
        }
        if (target.kind !== "string") {
          diagnostics.push(finding(file, "docsify.alias", "warning", `alias \`${from}\` does not name a route; the import keeps no redirect for it.`, alias.line));
          continue;
        }
        aliases.push({ from, to: String(target.value), line: alias.line });
      }
      continue;
    }
    if (key === "plugins") {
      unsupported(key, line, "plugins run in the browser; each is reported");
      if (node.kind !== "array") continue;
      for (const item of node.items ?? []) {
        const plugin = pluginName(item);
        plugins.push({ name: plugin, line: item.line });
        diagnostics.push(
          finding(file, "docsify.plugin", "warning", `plugin \`${plugin}\` runs in the browser; its content needs a person.`, item.line, item.column),
        );
      }
      continue;
    }
    unsupported(key, line, "the destination theme or build owns it");
  }

  for (const plugin of pluginScripts(text)) {
    plugins.push(plugin);
    diagnostics.push(
      finding(file, "docsify.plugin", "warning", `plugin \`${plugin.name}\` runs in the browser; its content needs a person.`, plugin.line),
    );
  }

  const config: DocsifyConfiguration = {
    version: 1,
    format: "mizzen-docsify-config",
    file,
    ...(name === undefined ? {} : { name }),
    homepage,
    ...(sidebar === undefined ? {} : { sidebar }),
    ...(coverpage === undefined ? {} : { coverpage }),
    ...(navbar === undefined ? {} : { navbar }),
    routerMode,
    plugins,
    aliases,
    settings,
  };
  return { config, diagnostics };
}
