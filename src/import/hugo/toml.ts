/**
 * The TOML subset a Hugo configuration and TOML front matter use: comments, dotted keys, `[table]` headers, and one
 * value per line that is a string, number, boolean, or list of those. Anything else, such as an array of tables or a
 * multi-line string, is refused with the line that writes it, so the import never guesses at a value.
 */

/** One decoded TOML value. */
export type TomlValue = string | number | boolean | readonly (string | number | boolean)[];

/** One `key = value` line, with its full dotted key path. */
export interface TomlEntry {
  readonly key: readonly string[];
  readonly line: number;
  readonly value: TomlValue;
}

/** One `[table]` header, with its dotted key path. */
export interface TomlTable {
  readonly key: readonly string[];
  readonly line: number;
}

/** Everything the subset parser read. */
export interface TomlDocument {
  readonly entries: readonly TomlEntry[];
  readonly tables: readonly TomlTable[];
}

/** The document, or the first line that is not in the subset. */
export interface TomlResult {
  readonly document?: TomlDocument;
  readonly error?: { readonly message: string; readonly line: number };
}

/** The first index of one of `markers` that is outside a quoted string, or `-1`. */
function outside(text: string, markers: string, from = 0): number {
  let quote: string | undefined;
  for (let index = from; index < text.length; index++) {
    const character = text[index]!;
    if (quote !== undefined) {
      if (character === "\\" && quote === '"') index++;
      else if (character === quote) quote = undefined;
      continue;
    }
    if (character === '"' || character === "'") quote = character;
    else if (markers.includes(character)) return index;
  }
  return -1;
}

/** One dotted key part, unquoted, or `undefined` when it is not a bare or quoted key. */
function keyPart(text: string): string | undefined {
  const part = text.trim();
  if (part.startsWith('"') && part.endsWith('"')) {
    try {
      const value: unknown = JSON.parse(part);
      return typeof value === "string" ? value : undefined;
    } catch {
      return undefined;
    }
  }
  if (part.startsWith("'") && part.endsWith("'")) return part.slice(1, -1);
  return /^[A-Za-z0-9_-]+$/.test(part) ? part : undefined;
}

/** A dotted key split at the dots outside quotes, or `undefined` when one part is not a key. */
function keyOf(text: string): string[] | undefined {
  const parts: string[] = [];
  let from = 0;
  for (;;) {
    const dot = outside(text, ".", from);
    const part = keyPart(text.slice(from, dot === -1 ? text.length : dot));
    if (part === undefined) return undefined;
    parts.push(part);
    if (dot === -1) return parts;
    from = dot + 1;
  }
}

/** A quoted string, number, boolean, date, or list of those, or `undefined` for any other value. */
function valueOf(text: string): TomlValue | undefined {
  const value = text.trim();
  if (value === "") return undefined;
  if (value.startsWith('"')) {
    if (!value.endsWith('"')) return undefined;
    try {
      const decoded: unknown = JSON.parse(value);
      return typeof decoded === "string" ? decoded : undefined;
    } catch {
      return undefined;
    }
  }
  if (value.startsWith("'")) return value.endsWith("'") && value.length >= 2 ? value.slice(1, -1) : undefined;
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^[+-]?\d+(?:\.\d+)?$/.test(value)) return Number(value);
  if (/^\d{4}-\d{2}-\d{2}(?:[T ][\d:.+-]+Z?)?$/.test(value)) return value;
  if (!value.startsWith("[") || !value.endsWith("]")) return undefined;

  const inner = value.slice(1, -1).trim();
  if (inner === "") return [];
  const items: (string | number | boolean)[] = [];
  let from = 0;
  for (;;) {
    const comma = outside(inner, ",", from);
    const item = valueOf(inner.slice(from, comma === -1 ? inner.length : comma));
    if (item === undefined || typeof item === "object") return undefined;
    items.push(item);
    if (comma === -1) return items;
    from = comma + 1;
  }
}

/** Parses the subset. A line outside it stops the parse at its own line. */
export function parseToml(text: string): TomlResult {
  const entries: TomlEntry[] = [];
  const tables: TomlTable[] = [];
  let table: string[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = index + 1;
    const comment = outside(raw, "#");
    const content = (comment === -1 ? raw : raw.slice(0, comment)).trim();
    if (content === "") continue;

    if (content.startsWith("[[")) return { error: { message: "an array of tables is not read; use one plain table", line } };
    if (content.startsWith("[")) {
      if (!content.endsWith("]")) return { error: { message: "the table header is not closed", line } };
      const key = keyOf(content.slice(1, -1));
      if (key === undefined) return { error: { message: "the table header is not a dotted key", line } };
      table = key;
      tables.push({ key, line });
      continue;
    }

    const equals = outside(content, "=");
    if (equals === -1) return { error: { message: "the line is not `key = value`", line } };
    const key = keyOf(content.slice(0, equals));
    if (key === undefined) return { error: { message: "the key is not a dotted key", line } };
    const value = valueOf(content.slice(equals + 1));
    if (value === undefined) {
      return { error: { message: "the value is not a string, number, boolean, date, or list of those", line } };
    }
    entries.push({ key: [...table, ...key], line, value });
  }
  return { document: { entries, tables } };
}
