/**
 * Reads an Astro content collections project as data: `src/content/config.ts` (or `src/content.config.ts`) declares the
 * collections and their `z.object` schemas, every folder under `src/content/` holds their entries, and each entry is one
 * record. Records are checked against the fields version 1 can read, references are checked against the records they
 * name, and a draft is kept as a record flag. A construct outside the subset is reported at its line, never guessed.
 */
import { isMap, isScalar, LineCounter, parseDocument } from "yaml";
import type {
  AstroCollection,
  AstroCollectionsFile,
  AstroCollectionsResult,
  AstroCollectionsSite,
  AstroFieldType,
  AstroRecord,
  AstroReference,
  AstroSchemaField,
  Diagnostic,
  SourcePos,
} from "../../contracts/index.ts";
import { parseFrontMatter } from "../../content/frontmatter.ts";

/** The content folder version 1 reads, relative to the source root. */
export const ASTRO_CONTENT_ROOT = "src/content";

/** The config file names version 1 reads, in the order the importer prefers them. */
export const ASTRO_COLLECTIONS_CONFIG_FILES = ["src/content/config.ts", "src/content/config.js", "src/content.config.ts"] as const;

/** The extensions that hold a content entry. */
const CONTENT = /\.(?:md|mdx|mdoc)$/i;

/** The extensions that hold a data entry. */
const DATA = /\.(?:json|ya?ml)$/i;

/** One declared collection before its entries are read. */
interface Declared {
  readonly name: string;
  readonly fields: readonly AstroSchemaField[];
}

/** A position at one line of a source file. */
function at(file: string, line: number, column = 1): SourcePos {
  return { file, line, column, endLine: line, endColumn: column };
}

/** One diagnostic with a stable code and a position. */
function finding(id: string, severity: "error" | "warning", message: string, file: string, line: number, column = 1): Diagnostic {
  return { id, severity, message, pos: at(file, line, column) };
}

/** Compares by code point, never by locale, so two runs read the same order. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The 1-based line of a character index. */
function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (text[i] === "\n") line++;
  return line;
}

/** The index of the quote that closes the string starting at `start`; the last index when it never closes. */
function stringEnd(text: string, start: number): number {
  const quote = text[start]!;
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === quote) return i;
  }
  return text.length - 1;
}

/** The index of the bracket that closes the one at `open`, skipping strings and comments, or -1. */
function closeOf(text: string, open: number): number {
  const stack: string[] = [];
  for (let i = open; i < text.length; i++) {
    const char = text[i]!;
    if (char === '"' || char === "'" || char === "`") {
      i = stringEnd(text, i);
      continue;
    }
    if (char === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      if (end === -1) return -1;
      i = end;
      continue;
    }
    if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    if (char === "{" || char === "[" || char === "(") stack.push(char);
    else if (char === "}" || char === "]" || char === ")") {
      stack.pop();
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/** One top-level entry of a brace or bracket block, with the index its text starts at. */
interface Entry {
  readonly from: number;
  readonly text: string;
}

/** Every top-level entry between an opening bracket and its close, split at commas and trimmed. */
function entriesOf(text: string, open: number, close: number): Entry[] {
  const entries: Entry[] = [];
  let start = open + 1;
  let depth = 0;
  for (let i = open + 1; i < close; i++) {
    const char = text[i]!;
    if (char === '"' || char === "'" || char === "`") {
      i = stringEnd(text, i);
      continue;
    }
    if (char === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? close : end;
      continue;
    }
    if (char === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? close : end + 1;
      continue;
    }
    if (char === "{" || char === "[" || char === "(") depth++;
    else if (char === "}" || char === "]" || char === ")") depth--;
    else if (char === "," && depth === 0) {
      pushEntry(entries, text, start, i);
      start = i + 1;
    }
  }
  pushEntry(entries, text, start, close);
  return entries;
}

/** Adds the entry between `from` and `to` when it holds anything but whitespace. */
function pushEntry(entries: Entry[], text: string, from: number, to: number): void {
  const raw = text.slice(from, to);
  const leading = raw.length - raw.trimStart().length;
  const trimmed = raw.trim();
  if (trimmed !== "") entries.push({ from: from + leading, text: trimmed });
}

/** The property name an object entry starts with, or `undefined` for a spread or a call. */
function keyOf(entry: Entry): string | undefined {
  const match = /^(["']?)([A-Za-z_$][\w$-]*)\1\s*:/.exec(entry.text);
  return match?.[2];
}

/** The text after a property name's colon. */
function valueOf(entry: Entry): string {
  const colon = entry.text.indexOf(":");
  return entry.text.slice(colon + 1).trim();
}

/** The braces of an inline `z.object({…})`, from the `(` the call starts with, or `undefined`. */
function objectBody(text: string, value: string, from: number): { open: number; close: number } | undefined {
  if (!/^z\.object\s*\(/.test(value)) return undefined;
  const open = text.indexOf("{", from);
  if (open === -1) return undefined;
  const close = closeOf(text, open);
  return close === -1 ? undefined : { open, close };
}

/** The types version 1 reads from an inline schema expression. */
const TYPES: readonly (readonly [RegExp, AstroFieldType])[] = [
  [/^z\.string\s*\(\s*\)/, "string"],
  [/^z\.number\s*\(\s*\)/, "number"],
  [/^z\.boolean\s*\(\s*\)/, "boolean"],
  [/^z\.(?:coerce\.)?date\s*\(\s*\)/, "date"],
];

/** A `reference("collection")` schema expression. */
const REFERENCE = /^reference\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/;

/** The head of an expression, such as `z.enum` or `min`, for a reason that names the construct. */
function headOf(expression: string): string {
  const trimmed = expression.replace(/^\./, "");
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?/.exec(trimmed)?.[0] ?? trimmed;
}

/** Every field an inline schema block declares, with the line that declares it. */
function fieldsOf(text: string, open: number, close: number, file: string, diagnostics: Diagnostic[]): AstroSchemaField[] {
  const fields: AstroSchemaField[] = [];
  for (const entry of entriesOf(text, open, close)) {
    const name = keyOf(entry);
    const line = lineAt(text, entry.from);
    if (name === undefined) {
      diagnostics.push(finding("astro.schema-unsupported", "warning", "the schema spreads an entry; version 1 reads inline fields only.", file, line));
      continue;
    }
    const expression = valueOf(entry);
    const base: AstroFieldType | undefined = TYPES.find(([pattern]) => pattern.test(expression))?.[1];
    const reference = REFERENCE.exec(expression);
    const type = base ?? (reference === null ? undefined : "reference");
    const matched = base === undefined ? reference?.[0].length ?? 0 : TYPES.find(([pattern]) => pattern.test(expression))![0].exec(expression)![0].length;
    const suffix = expression.slice(matched).trim();
    if (type === undefined || (suffix !== "" && !/^\.optional\s*\(\s*\)$/.test(suffix))) {
      diagnostics.push(
        finding(
          "astro.schema-unsupported",
          "warning",
          `\`${headOf(suffix === "" ? expression : suffix)}\` is outside the schema subset version 1 checks; \`${name}\` is kept and not validated.`,
          file,
          line,
        ),
      );
      fields.push({ name, required: false, line, reason: "outside the schema subset version 1 checks" });
      continue;
    }
    fields.push({
      name,
      type,
      required: !/^\.optional\s*\(\s*\)$/.test(suffix),
      ...(type === "reference" && reference !== null ? { collection: reference[1]! } : {}),
      line,
    });
  }
  return fields;
}

/** The fields a `defineCollection({…})` body declares, from the body's braces. */
function bodyFields(text: string, bodyOpen: number, bodyClose: number, file: string, diagnostics: Diagnostic[]): AstroSchemaField[] {
  const fields: AstroSchemaField[] = [];
  for (const property of entriesOf(text, bodyOpen, bodyClose)) {
    const key = keyOf(property);
    const propertyLine = lineAt(text, property.from);
    if (key === "loader") {
      diagnostics.push(
        finding(
          "astro.loader",
          "warning",
          "version 1 reads the `src/content/<collection>/` folder layout, not a loader; the entries in that folder are still read.",
          file,
          propertyLine,
        ),
      );
      continue;
    }
    if (key !== "schema") continue;
    const schema = objectBody(text, valueOf(property), property.from);
    if (schema === undefined) {
      diagnostics.push(
        finding(
          "astro.schema-unsupported",
          "warning",
          "`schema` is not an inline `z.object({…})`; version 1 reads this collection's records without validating them.",
          file,
          propertyLine,
        ),
      );
      continue;
    }
    fields.push(...fieldsOf(text, schema.open, schema.close, file, diagnostics));
  }
  return fields;
}

/** Every `const name = defineCollection({…})` variable the config declares, keyed by its name. */
function declarationsOf(text: string, file: string, diagnostics: Diagnostic[]): ReadonlyMap<string, readonly AstroSchemaField[]> {
  const declared = new Map<string, readonly AstroSchemaField[]>();
  for (const match of text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*defineCollection\s*\(\s*\{/g)) {
    const bodyOpen = match.index + match[0].length - 1;
    const bodyClose = closeOf(text, bodyOpen);
    if (bodyClose === -1) continue;
    declared.set(match[1]!, bodyFields(text, bodyOpen, bodyClose, file, diagnostics));
  }
  return declared;
}

/** Every collection an `export const collections = {…}` declares, in declaration order. */
function collectionsOf(file: string, text: string, diagnostics: Diagnostic[]): Declared[] | undefined {
  const match = /\bcollections\s*=\s*\{/.exec(text);
  if (match === null) return undefined;
  const open = text.indexOf("{", match.index);
  const close = closeOf(text, open);
  if (close === -1) return undefined;
  const declared = declarationsOf(text, file, diagnostics);
  const collections: Declared[] = [];
  for (const entry of entriesOf(text, open, close)) {
    const line = lineAt(text, entry.from);
    const shorthand = /^(["']?)([A-Za-z_$][\w$]*)\1$/.exec(entry.text);
    const name = keyOf(entry) ?? shorthand?.[2];
    if (name === undefined) {
      diagnostics.push(finding("astro.config-unsupported", "warning", "the collections object spreads an entry; version 1 reads named `defineCollection` calls only.", file, line));
      continue;
    }
    const value = keyOf(entry) === undefined ? "" : valueOf(entry);
    if (/^defineCollection\s*\(\s*\{/.test(value)) {
      const bodyOpen = text.indexOf("{", entry.from);
      const bodyClose = closeOf(text, bodyOpen);
      collections.push({ name, fields: bodyClose === -1 ? [] : bodyFields(text, bodyOpen, bodyClose, file, diagnostics) });
      continue;
    }
    const variable = shorthand?.[2] ?? /^([A-Za-z_$][\w$]*)$/.exec(value)?.[1];
    const fields = variable === undefined ? undefined : declared.get(variable);
    if (fields === undefined) {
      diagnostics.push(finding("astro.config-unsupported", "warning", `\`${name}\` is not an inline \`defineCollection({…})\` or a declared collection; its entries are read without a schema.`, file, line));
      collections.push({ name, fields: [] });
      continue;
    }
    collections.push({ name, fields });
  }
  return collections;
}

/** The 1-based line of every top-level key a YAML mapping writes, keyed by name. */
function keyLines(text: string, file: string): { readonly keys: ReadonlyMap<string, number>; readonly value?: unknown; readonly problem?: Diagnostic } {
  const counter = new LineCounter();
  const doc = parseDocument(text, { lineCounter: counter });
  const error = doc.errors[0];
  if (error !== undefined) {
    const start = error.linePos?.[0];
    return {
      keys: new Map(),
      problem: finding("astro.entry", "error", `${file} is not valid JSON or YAML: ${error.message}`, file, start?.line ?? 1, start?.col ?? 1),
    };
  }
  const keys = new Map<string, number>();
  if (isMap(doc.contents)) {
    for (const pair of doc.contents.items) {
      const key = pair.key;
      const range = (key as { range?: readonly number[] } | null)?.range;
      if (isScalar(key) && typeof key.value === "string" && range !== undefined) {
        keys.set(key.value, counter.linePos(range[0]!).line);
      }
    }
  }
  return { keys, value: doc.toJS() };
}

/** The fields of a Markdown entry's front matter, with the line of each top-level key. */
function frontMatterOf(text: string, file: string): { readonly keys: ReadonlyMap<string, number>; readonly data: Readonly<Record<string, unknown>>; readonly diagnostics: readonly Diagnostic[] } {
  const parsed = parseFrontMatter(text, file);
  const keys = new Map<string, number>();
  if (text.startsWith("---")) {
    const lines = text.split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      if (/^---\s*$/.test(lines[i]!)) break;
      const match = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_$][\w$-]*))\s*:/.exec(lines[i]!);
      if (match !== null) keys.set(match[1] ?? match[2] ?? match[3]!, i + 1);
    }
  }
  return { keys, data: parsed.data, diagnostics: parsed.diagnostics };
}

/** The type name a value must hold for a schema field; a date accepts a `Date` or a parseable string. */
function matchesType(type: AstroFieldType, value: unknown): boolean {
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number";
  if (type === "boolean") return typeof value === "boolean";
  if (type === "date") return value instanceof Date || (typeof value === "string" && !Number.isNaN(Date.parse(value)));
  return typeof value === "string";
}

/** The noun a schema field's type is reported by. */
const NOUNS: Readonly<Record<AstroFieldType, string>> = {
  string: "a string",
  number: "a number",
  boolean: "a boolean",
  date: "a date",
  reference: "an entry id",
};

/**
 * Reads the declared collections and every record under `src/content/`. A missing config or collections object refuses
 * the site; a record problem, an undeclared folder, and an unreadable construct are reported with their line.
 */
export function readAstroCollectionsOf(files: readonly AstroCollectionsFile[]): AstroCollectionsResult {
  const ordered = [...files].sort((a, b) => byCodePoint(a.path, b.path));
  const paths = new Map(ordered.map((file) => [file.path, file.text]));
  const configPath = ASTRO_COLLECTIONS_CONFIG_FILES.find((path) => paths.has(path));
  if (configPath === undefined) {
    return {
      diagnostics: [
        finding(
          "astro.config-missing",
          "error",
          "no src/content/config.ts, src/content/config.js, or src/content.config.ts; choose `starlight` for a Starlight site.",
          ASTRO_COLLECTIONS_CONFIG_FILES[0],
          1,
        ),
      ],
    };
  }

  const configText = paths.get(configPath)!;
  const diagnostics: Diagnostic[] = [];
  const declared = collectionsOf(configPath, configText, diagnostics);
  if (declared === undefined) {
    return {
      diagnostics: [
        ...diagnostics,
        finding("astro.collections-missing", "error", "the Astro config exports no `collections` object.", configPath, 1),
      ],
    };
  }

  const names = new Set(declared.map((collection) => collection.name));
  const entries = new Map<string, AstroCollectionsFile[]>();
  const undeclared = new Map<string, AstroCollectionsFile>();
  for (const file of ordered) {
    if (file.path === configPath || !file.path.startsWith(`${ASTRO_CONTENT_ROOT}/`)) continue;
    const relative = file.path.slice(ASTRO_CONTENT_ROOT.length + 1);
    const folder = relative.split("/")[0]!;
    if (relative === folder) continue;
    if (!names.has(folder)) {
      const first = undeclared.get(folder);
      if (first === undefined || file.path < first.path) undeclared.set(folder, file);
      continue;
    }
    const list = entries.get(folder) ?? [];
    list.push(file);
    entries.set(folder, list);
  }
  for (const [folder, file] of undeclared) {
    diagnostics.push(
      finding(
        "astro.collection-undeclared",
        "warning",
        `\`${folder}\` is not in the config's \`collections\`; its entries are not read.`,
        file.path,
        1,
      ),
    );
  }

  const read: { readonly record: AstroRecord; readonly keys: ReadonlyMap<string, number> }[] = [];
  for (const collection of declared) {
    const held = [...(entries.get(collection.name) ?? [])].sort((a, b) => byCodePoint(a.path, b.path));
    for (const file of held) {
      const relative = file.path.slice(`${ASTRO_CONTENT_ROOT}/${collection.name}/`.length);
      const id = relative.replace(/\.[^./]+$/, "");
      if (CONTENT.test(file.path)) {
        const parsed = frontMatterOf(file.text, file.path);
        diagnostics.push(...parsed.diagnostics);
        const record: AstroRecord = {
          collection: collection.name,
          id,
          source: file.path,
          line: file.text.startsWith("---") ? 2 : 1,
          draft: parsed.data.draft === true,
          fields: parsed.data,
          references: referencesOf(collection, parsed.data, parsed.keys),
        };
        read.push({ record, keys: parsed.keys });
        continue;
      }
      if (!DATA.test(file.path)) continue;
      const parsed = keyLines(file.text, file.path);
      if (parsed.problem !== undefined) {
        diagnostics.push(parsed.problem);
        continue;
      }
      const value = parsed.value;
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        diagnostics.push(finding("astro.entry", "error", `${file.path} is not one record object; a data entry holds one mapping.`, file.path, 1));
        continue;
      }
      const fields = value as Readonly<Record<string, unknown>>;
      const record: AstroRecord = {
        collection: collection.name,
        id,
        source: file.path,
        line: 1,
        draft: fields.draft === true,
        fields,
        references: referencesOf(collection, fields, parsed.keys),
      };
      read.push({ record, keys: parsed.keys });
    }
  }

  const records = read.map((entry) => entry.record);
  const collections: AstroCollection[] = declared.map((collection) => ({
    name: collection.name,
    kind: records.some((record) => record.collection === collection.name && DATA.test(record.source)) ? "data" : "content",
    folder: collection.name,
    fields: collection.fields,
  }));

  const ids = new Map<string, Set<string>>();
  for (const record of records) {
    const set = ids.get(record.collection) ?? new Set<string>();
    if (set.has(record.id)) {
      diagnostics.push(
        finding(
          "astro.record-duplicate",
          "error",
          `\`${record.collection}/${record.id}\` is declared twice; one entry id names one record.`,
          record.source,
          record.line,
        ),
      );
    }
    set.add(record.id);
    ids.set(record.collection, set);
  }

  for (const { record, keys } of read) {
    const collection = declared.find((entry) => entry.name === record.collection)!;
    for (const field of collection.fields) {
      if (field.type === undefined) continue;
      const held = Object.hasOwn(record.fields, field.name);
      const line = keys.get(field.name) ?? record.line;
      if (!held) {
        if (!field.required) continue;
        diagnostics.push(
          finding(
            "astro.record",
            "error",
            `the \`${record.collection}\` record \`${record.id}\` has no \`${field.name}\`, which its schema requires.`,
            record.source,
            record.line,
          ),
        );
        continue;
      }
      const value = record.fields[field.name];
      if (!matchesType(field.type, value)) {
        diagnostics.push(
          finding(
            "astro.record",
            "error",
            `the \`${record.collection}\` record \`${record.id}\` writes \`${field.name}\` as ${NOUNS[field.type]}.`,
            record.source,
            line,
          ),
        );
        continue;
      }
      if (field.type !== "reference" || field.collection === undefined) continue;
      if (field.collection === record.collection) {
        if (ids.get(field.collection)?.has(value as string) !== true) missingReference(record, field, value, line, diagnostics);
        continue;
      }
      if (!names.has(field.collection)) {
        diagnostics.push(
          finding(
            "astro.reference",
            "error",
            `\`${field.name}\` references the undeclared collection \`${field.collection}\`.`,
            record.source,
            line,
          ),
        );
        continue;
      }
      if (ids.get(field.collection)?.has(value as string) !== true) missingReference(record, field, value, line, diagnostics);
    }
  }

  const site: AstroCollectionsSite = {
    version: 1,
    format: "mizzen-astro-collections",
    contentRoot: ASTRO_CONTENT_ROOT,
    collections,
    records,
  };
  return { site, diagnostics };
}

/** One diagnostic for a reference whose target holds no record with that id. */
function missingReference(record: AstroRecord, field: AstroSchemaField, value: unknown, line: number, diagnostics: Diagnostic[]): void {
  diagnostics.push(
    finding(
      "astro.reference",
      "error",
      `\`${field.name}\` names \`${String(value)}\`, which is not a record in \`${field.collection}\`.`,
      record.source,
      line,
    ),
  );
}

/** Every reference field the record fills with a string, in schema order. */
function referencesOf(
  collection: Declared,
  fields: Readonly<Record<string, unknown>>,
  keys: ReadonlyMap<string, number>,
): readonly AstroReference[] {
  const references: AstroReference[] = [];
  for (const field of collection.fields) {
    if (field.type !== "reference" || field.collection === undefined) continue;
    const value = fields[field.name];
    if (typeof value !== "string") continue;
    references.push({
      field: field.name,
      collection: field.collection,
      id: value,
      line: keys.get(field.name) ?? 1,
    });
  }
  return references;
}
