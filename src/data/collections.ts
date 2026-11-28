/**
 * Reads the collections a site config declares: a YAML or JSON file, a CSV file, an installed package, or a pinned
 * `https:` source. Records keep their source order and the exact span of the record and each top-level field, so a
 * later stage can point at the line to edit.
 *
 * Collections are read in addition to `Site.data`; nothing here changes what `_data` holds. A content problem is a
 * diagnostic, never a throw: one bad record is left out while the sound ones load, and a source that cannot be read
 * adds no records and says why.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { isMap, isSeq, parseDocument, LineCounter, type Document, type Node } from "yaml";
import type {
  Collection,
  DataRecord,
  RecordPos,
  DataStats,
  Diagnostic,
  SiteConfig,
  SourcePos,
} from "../contracts/index.ts";
import { applyDates } from "./checks/dates.ts";
import { checkReferences } from "./checks/references.ts";
import { checkUnique } from "./checks/unique.ts";
import { buildAggregate } from "./aggregate.ts";
import { parseCsv } from "./csv.ts";
import { deriveRecords } from "./derived.ts";
import { applyJoins } from "./join.ts";
import { checkFieldSizes, checkRecordCount, checkSourceBytes, dataLimitsOf } from "./limits.ts";
import { emptyLock, readLock, type DataLock } from "./lock.ts";
import { isExtractedSource, readLockedExtraction } from "./extract.ts";
import { resolveNpmSource } from "./package-source.ts";
import { skippedSummary } from "./policy.ts";
import { fieldPositionsOf, keyPositionsOf, keyText, lineIndex, mappingPairs, nodePos, sourcePosOf } from "./positions.ts";
import { readRemoteSource } from "./remote-source.ts";
import { sourcesOf } from "./sources.ts";
import { compileSchemas, validateRecords } from "./schema.ts";
import { compareSchemas } from "./schema-evolution.ts";
import type { SourceFormat } from "./schema-fix.ts";
import { transformRecords, type TransformEvent } from "./transform.ts";
import { applyCollectionKnowledge } from "../knowledge/records.ts";

/** What {@link loadCollections} read. */
export interface CollectionsResult {
  /** Collections keyed by name, in config order; a source that failed is absent. */
  readonly collections: Readonly<Record<string, Collection>>;
  /** Every finding, in the order it was made. */
  readonly diagnostics: readonly Diagnostic[];
  /** What the build read and left out, for `doctor` and the build summary. */
  readonly stats: DataStats;
}

/** Options of {@link loadCollections}. */
export interface LoadCollectionsOptions {
  /** Absolute site root, where `mizzen.yml`, the lock file, and `node_modules` live. */
  readonly root: string;
  /** The loaded config. */
  readonly config: SiteConfig;
  /** Called once per field change a collection's transformation rules made. */
  readonly onTransformEvent?: (event: TransformEvent) => void;
}

/** True when a source is a URL or a package address rather than a path in the site. */
function isAddress(source: string): boolean {
  return /^[a-z][a-z\d+.-]*:/i.test(source);
}

/** What one source of a collection gave: its text or locked records, and where it came from. */
interface Acquired {
  /** The path shown in findings and positions. */
  readonly display: string;
  /** The file's text; absent when `lockedRecords` hold the records. */
  readonly text?: string;
  /** Records read from a locked extraction. */
  readonly lockedRecords?: readonly DataRecord[];
  /** The installed package an `npm:` source came from. */
  readonly packageInfo?: Collection["package"];
  /** True for a file in the site that the author edits. */
  readonly editable: boolean;
}

/** `file:line:column` of a record's span, for a finding that names two records. */
function placeOf(pos: RecordPos): string {
  return `${pos.file}:${pos.startLine}:${pos.startColumn}`;
}

/**
 * True for a fetched JSON API: `records` names the array inside each response, and a build reads the one list
 * `mizzen data fetch` stored. For a local or `npm:` file, `records` is the path to the list inside the file instead.
 */
function isApiSource(entry: { readonly source: string; readonly records?: string }): boolean {
  return entry.records !== undefined && isAddress(entry.source) && !entry.source.startsWith("npm:");
}

/** The position with the collection's configured source and whether `file` is a local file the author can edit. */
function stamped(pos: RecordPos, source: string, editable: boolean): RecordPos {
  return { ...pos, source, editable };
}

/**
 * Names the configured source on every position of the records, so a theme can link to a file only when `editable`.
 * The stored copy a download or extraction is read from stays in `file`.
 */
function withSource(records: readonly DataRecord[] | undefined, source: string, editable: boolean): readonly DataRecord[] | undefined {
  if (records === undefined) return undefined;
  return records.map((record) => ({
    ...record,
    position: stamped(record.position, source, editable),
    fieldPositions: Object.fromEntries(Object.entries(record.fieldPositions).map(([field, pos]) => [field, stamped(pos, source, editable)])),
    ...(record.keyPositions === undefined
      ? {}
      : { keyPositions: Object.fromEntries(Object.entries(record.keyPositions).map(([field, pos]) => [field, stamped(pos, source, editable)])) }),
  }));
}

/** A position at the start of the config file, used when the exact source line cannot be found. */
function atConfig(): SourcePos {
  return { file: "mizzen.yml", line: 1, column: 1, endLine: 1, endColumn: 1 };
}

/**
 * Where a collection's `source` is written in `mizzen.yml`, so a source-level problem points at the config line.
 * The search is literal and first-match; a site without a config file gets the start of a path that does not exist.
 */
function configPosition(root: string, source: string): SourcePos {
  let text: string;
  try {
    text = readFileSync(resolve(root, "mizzen.yml"), "utf8");
  } catch {
    return atConfig();
  }
  const index = lineIndex(text);
  const offset = text.indexOf(source);
  if (offset < 0) return atConfig();
  const begin = lineColumnAt(index, offset);
  const finish = lineColumnAt(index, offset + source.length - 1);
  return {
    file: "mizzen.yml",
    line: begin.line,
    column: begin.column,
    endLine: finish.line,
    endColumn: finish.column,
  };
}

/** Where a collection's name is written in `mizzen.yml`, for a finding about the collection as a whole. */
function collectionConfigPosition(root: string, name: string): SourcePos {
  let text: string;
  try {
    text = readFileSync(resolve(root, "mizzen.yml"), "utf8");
  } catch {
    return atConfig();
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`^[ \\t]{2}${escaped}[ \\t]*:`, "m").exec(text);
  if (match === null) return atConfig();
  const index = lineIndex(text);
  const begin = lineColumnAt(index, match.index);
  const finish = lineColumnAt(index, match.index + match[0].length - 1);
  return { file: "mizzen.yml", line: begin.line, column: begin.column, endLine: finish.line, endColumn: finish.column };
}

/** The 1-based line and code-point column of `offset`, matching {@link lineIndex}. */
function lineColumnAt(
  index: { readonly text: string; readonly starts: readonly number[] },
  offset: number,
): { readonly line: number; readonly column: number } {
  let line = 1;
  for (let i = 0; i < index.starts.length; i++) {
    if (index.starts[i]! > offset) break;
    line = i + 1;
  }
  let column = 1;
  for (const _ of index.text.slice(index.starts[line - 1]!, offset)) column += 1;
  return { line, column };
}

/** A plain own-key copy of a parsed mapping, so a key such as `__proto__` is a field and not the prototype. */
function plainOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    Object.defineProperty(copy, key, {
      value: (value as Record<string, unknown>)[key],
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  return copy;
}

/** The scalar id of a record, as the config names it or as `id`; `undefined` when it is missing or not a scalar. */
function idOf(fields: Readonly<Record<string, unknown>>, idField: string): string | undefined {
  const value = fields[idField];
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

/** The format a source's fix suggestions are written in; a source that loaded has one of the three kinds. */
export function formatOf(source: string): SourceFormat {
  return kindOf(source) ?? "yaml";
}

/** The source kind from an address or path, ignoring a URL's query and fragment. */
function kindOf(source: string): "csv" | "yaml" | "json" | undefined {
  const path = source.split(/[?#]/, 1)[0] ?? source;
  const match = /\.([a-z\d]+)$/i.exec(path);
  const extension = match?.[1]?.toLowerCase();
  if (extension === "csv") return "csv";
  if (extension === "yml" || extension === "yaml") return "yaml";
  if (extension === "json") return "json";
  return undefined;
}

/** The offset in `text` a JSON parser's `position N` names, or 0 when the message has none. */
function jsonOffset(message: string): number {
  const match = /position (\d+)/.exec(message);
  return match ? Number(match[1]) : 0;
}

/** The span of a parser message, or the start of the file. */
function errorPos(text: string, file: string, offset: number): SourcePos {
  const index = lineIndex(text);
  const begin = lineColumnAt(index, Math.min(offset, Math.max(0, text.length - 1)));
  return { file, line: begin.line, column: begin.column, endLine: begin.line, endColumn: begin.column };
}

/**
 * Follows a dot path of mapping keys from the root of a parsed document to the list or mapping of records. A path
 * that leaves the document, or ends on a scalar, is a `data.records-path` finding at the deepest key that exists (the
 * root when even the first key is missing), and the source adds no records.
 */
function nodeAtRecordsPath(
  collection: string,
  file: string,
  index: ReturnType<typeof lineIndex>,
  document: Document.Parsed,
  contents: Node | null,
  path: string,
  diagnostics: Diagnostic[],
): { readonly node: Node; readonly value: unknown } | undefined {
  let node: Node | null = contents;
  let deepest: Node | null = contents;
  const walked: string[] = [];
  const fail = (why: string): undefined => {
    diagnostics.push({
      id: "data.records-path",
      severity: "error",
      message: `Collection "${collection}" has no record list or mapping at "${path}": ${why}.`,
      pos: sourcePosOf(deepest === null ? { file, startLine: 1, startColumn: 1, endLine: 1, endColumn: 1 } : nodePos(index, file, deepest)),
      help: "Set `records` to the dot path of an array or mapping of records, such as `rules`.",
    });
    return undefined;
  };
  for (const segment of path.split(".")) {
    if (node === null || !isMap(node)) {
      return fail(walked.length === 0 ? "the document is not a mapping" : `"${walked.join(".")}" is not a mapping`);
    }
    const pair = mappingPairs(node).find((candidate) => keyText(candidate) === segment);
    if (pair === undefined) {
      return fail(walked.length === 0 ? `the document has no "${segment}" key` : `"${walked.join(".")}" has no "${segment}" key`);
    }
    walked.push(segment);
    deepest = pair.key as Node;
    const next = pair.value as Node | null;
    node = next === null || typeof next !== "object" ? null : next;
  }
  if (node === null || (!isSeq(node) && !isMap(node))) return fail(`"${path}" is not an array or a mapping`);
  return { node, value: node.toJS(document) as unknown };
}

/** Builds records from a parsed YAML or JSON document and its JS value, or from the list at `recordsPath` inside it. */
function recordsOfDocument(
  collection: string,
  file: string,
  text: string,
  document: Document.Parsed,
  idField: string,
  diagnostics: Diagnostic[],
  recordsPath?: string,
): DataRecord[] | undefined {
  const index = lineIndex(text);
  let contents = document.contents as Node | null;
  let value: unknown;
  if (recordsPath === undefined) {
    if (contents === null) return [];
    value = document.toJS() as unknown;
  } else {
    const found = nodeAtRecordsPath(collection, file, index, document, contents, recordsPath, diagnostics);
    if (found === undefined) return undefined;
    contents = found.node;
    value = found.value;
  }
  if (contents === null) return [];

  if (isSeq(contents)) {
    const list = Array.isArray(value) ? value : [];
    const records: DataRecord[] = [];
    for (let position = 0; position < contents.items.length; position++) {
      const item = contents.items[position] as Node;
      const fields = plainOf(list[position]);
      if (fields === undefined) {
        diagnostics.push({
          id: "data.record-not-mapping",
          severity: "error",
          message: `Record ${position + 1} of "${collection}" is not a mapping of fields.`,
          pos: sourcePosOf(nodePos(index, file, item)),
          help: "Write each record as `field: value` pairs.",
        });
        continue;
      }
      const id = idOf(fields, idField);
      if (id === undefined) {
        diagnostics.push({
          id: "data.record-missing-id",
          severity: "error",
          message: `A record of "${collection}" has no "${idField}" field to use as its id.`,
          pos: sourcePosOf(nodePos(index, file, item)),
          help: `Add a scalar \`${idField}\` field, or set \`collections.${collection}.id\` to another field.`,
        });
        continue;
      }
      records.push({
        id,
        fields,
        position: nodePos(index, file, item),
        fieldPositions: fieldPositionsOf(index, file, item),
        keyPositions: keyPositionsOf(index, file, item),
      });
    }
    return records;
  }

  if (isMap(contents)) {
    const map = plainOf(value) ?? {};
    const records: DataRecord[] = [];
    for (const pair of mappingPairs(contents)) {
      const id = keyText(pair);
      const valueNode = pair.value as Node | null;
      const fields = id === undefined ? undefined : plainOf(map[id]);
      if (id === undefined || valueNode === null || typeof valueNode !== "object" || fields === undefined) {
        diagnostics.push({
          id: "data.record-not-mapping",
          severity: "error",
          message: `An entry of "${collection}" is not a mapping of fields keyed by its id.`,
          pos: sourcePosOf(valueNode === null || typeof valueNode !== "object" ? nodePos(index, file, pair.key as Node) : nodePos(index, file, valueNode)),
          help: "Write each entry as `id:` followed by its fields.",
        });
        continue;
      }
      records.push({
        id,
        fields,
        position: nodePos(index, file, valueNode),
        fieldPositions: fieldPositionsOf(index, file, valueNode),
        keyPositions: keyPositionsOf(index, file, valueNode),
      });
    }
    return records;
  }

  diagnostics.push({
    id: "data.collection-shape",
    severity: "error",
    message: `Collection "${collection}" must be a list of records or a mapping of id to record.`,
    pos: sourcePosOf(nodePos(index, file, contents)),
    help: "Start the file with `- id: …` for a list, or `id:` followed by fields for a mapping.",
  });
  return undefined;
}

/** Reads the bytes and display path of one resolved local file, with its size checked before the text is held. */
async function localBytes(
  collection: string,
  file: string,
  display: string,
  limits: ReturnType<typeof dataLimitsOf>,
  diagnostics: Diagnostic[],
  pos: SourcePos,
): Promise<string | undefined> {
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    diagnostics.push({
      id: "data.source-missing",
      severity: "error",
      message: `Collection "${collection}" reads ${display}, which does not exist.`,
      pos,
      help: "Check `collections.<name>.source` in mizzen.yml.",
    });
    return undefined;
  }
  const tooLarge = checkSourceBytes(collection, display, size, limits);
  if (tooLarge !== undefined) {
    diagnostics.push(tooLarge);
    return undefined;
  }
  try {
    return await readFile(file, "utf8");
  } catch {
    diagnostics.push({
      id: "data.source-unreadable",
      severity: "error",
      message: `Collection "${collection}" cannot read ${display}.`,
      pos,
      help: "Point the collection at a readable file.",
    });
    return undefined;
  }
}

/** Reads a CSV or YAML/JSON source into records, adding every finding to `diagnostics`. */
export function readText(
  collection: string,
  source: string,
  display: string,
  text: string,
  idField: string,
  diagnostics: Diagnostic[],
  kindHint?: "json",
  recordsPath?: string,
): DataRecord[] | undefined {
  const kind = kindHint ?? kindOf(source);
  if (kind === undefined) {
    diagnostics.push({
      id: "data.source-kind",
      severity: "error",
      message: `Collection "${collection}" reads ${display}, whose kind is not supported.`,
      help: "Use a .yml, .yaml, .json, or .csv source.",
    });
    return undefined;
  }

  if (kind === "csv") {
    if (recordsPath !== undefined) {
      diagnostics.push({
        id: "data.records-path",
        severity: "error",
        message: `Collection "${collection}" sets \`records: ${recordsPath}\`, but ${display} is a CSV file with no nested records.`,
        help: "Remove `records`, or point the collection at a YAML or JSON file.",
      });
      return undefined;
    }
    const parsed = parseCsv(text, display);
    diagnostics.push(...parsed.diagnostics);
    if (parsed.header.length === 0) return undefined;
    const records: DataRecord[] = [];
    for (const row of parsed.rows) {
      const id = idOf(row.fields, idField);
      if (id === undefined) {
        diagnostics.push({
          id: "data.record-missing-id",
          severity: "error",
          message: `A row of "${collection}" has no "${idField}" column to use as its id.`,
          pos: sourcePosOf(row.position),
          help: `Add a \`${idField}\` column, or set \`collections.${collection}.id\` to another column.`,
        });
        continue;
      }
      records.push({
        id,
        fields: { ...row.fields },
        position: row.position,
        fieldPositions: row.fieldPositions,
        keyPositions: parsed.headerPositions,
      });
    }
    return records;
  }

  if (kind === "json") {
    try {
      JSON.parse(text);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      diagnostics.push({
        id: "data.invalid-json",
        severity: "error",
        message: `Invalid JSON in ${display}: ${message}`,
        pos: errorPos(text, display, jsonOffset(message)),
      });
      return undefined;
    }
  }

  const lineCounter = new LineCounter();
  const document = parseDocument(text, { lineCounter });
  if (document.errors.length > 0) {
    const error = document.errors[0]!;
    const start = error.linePos?.[0];
    diagnostics.push({
      id: kind === "json" ? "data.invalid-json" : "data.invalid-yaml",
      severity: "error",
      message: `Invalid ${kind === "json" ? "JSON" : "YAML"} in ${display}: ${error.message.split("\n")[0]}`,
      pos: {
        file: display,
        line: start?.line ?? 1,
        column: start?.col ?? 1,
        endLine: start?.line ?? 1,
        endColumn: start?.col ?? 1,
      },
    });
    return undefined;
  }

  return recordsOfDocument(collection, display, text, document, idField, diagnostics, recordsPath);
}

/**
 * Reads a field an earlier record still holds under an old name as its new name, moving its value and spans.
 * A record that holds both keeps the new value, loses the old one, and earns a warning at the old key.
 */
export function applySchemaRenames(
  collection: string,
  records: readonly DataRecord[],
  renames: Readonly<Record<string, string>>,
  diagnostics: Diagnostic[],
): readonly DataRecord[] {
  const pairs = Object.entries(renames);
  if (pairs.length === 0) return records;
  return records.map((record) => {
    let next = record;
    for (const [now, old] of pairs) {
      if (!Object.hasOwn(next.fields, old)) continue;
      const conflict = Object.hasOwn(next.fields, now);
      if (conflict) {
        const pos = next.keyPositions?.[old] ?? next.fieldPositions[old] ?? next.position;
        diagnostics.push({
          id: "data.schema-rename-conflict",
          severity: "warning",
          message: `Record "${record.id}" of "${collection}" holds both "${old}" and "${now}"; the "${now}" value is kept.`,
          pos: sourcePosOf(pos),
        });
      }
      next = {
        ...next,
        fields: renameKey(next.fields, old, now, conflict),
        fieldPositions: renameKey(next.fieldPositions, old, now, conflict),
        ...(next.keyPositions === undefined ? {} : { keyPositions: renameKey(next.keyPositions, old, now, conflict) }),
      };
    }
    return next;
  });
}

/** `old` renamed to `now` where it sits, or dropped when the new name is also present. */
function renameKey<T>(values: Readonly<Record<string, T>>, old: string, now: string, drop: boolean): Record<string, T> {
  const entries: [string, T][] = [];
  for (const [key, value] of Object.entries(values)) {
    if (key !== old) entries.push([key, value]);
    else if (!drop) entries.push([now, value]);
  }
  return Object.fromEntries(entries);
}

/**
 * Loads every collection the config declares, in config order. Each source is read once; a source that cannot be
 * read or parsed is reported and left out, and the lock file is validated whenever the site declares collections.
 */
export async function loadCollections(options: LoadCollectionsOptions): Promise<CollectionsResult> {
  const { root, config } = options;
  const diagnostics: Diagnostic[] = [];
  const collections: Record<string, Collection> = {};
  const names = Object.keys(config.collections);
  const configPositions: Record<string, SourcePos> = {};
  for (const name of names) configPositions[name] = configPosition(root, config.collections[name]!.source);
  const schemas = compileSchemas(root, config, configPositions, diagnostics);
  let read = 0;
  let skipped = 0;
  /** Collections whose records are finished after every join resolved, with the transform rule that last touched a field. */
  const joined = new Set<string>();
  const lastRuleByName: Record<string, Readonly<Record<string, string>>> = {};
  const transformed = new Set<string>();

  /** Schema, uniqueness, dates, and derived values for a collection's final records, joined or not. */
  const finishCollection = (
    name: string,
    entry: (typeof config.collections)[string],
    source: string,
    kept: readonly DataRecord[],
    schema: ReturnType<typeof compileSchemas>["schemas"][string] | undefined,
    lastRuleByField: Readonly<Record<string, string>>,
    transforming: boolean,
  ): readonly DataRecord[] => {
    let records = kept;
    if (schema !== undefined) {
      const validated = validateRecords(
        name,
        records,
        schema,
        entry,
        !isApiSource(entry) && !isExtractedSource(source) ? formatOf(source) : "json",
        diagnostics,
        transforming
          ? { stage: "output", stepOf: (field) => (field === undefined ? undefined : lastRuleByField[field]) }
          : undefined,
      );
      records = validated.records;
      skipped += validated.skipped;
    }
    checkUnique(name, records, entry, diagnostics);
    records = applyDates(name, records, entry.dates ?? [], diagnostics);
    const derived = deriveRecords(name, records, entry.derived, config.asOf, configPositions[name] ?? atConfig());
    diagnostics.push(...derived.diagnostics);
    return derived.records;
  };

  let lock: DataLock | undefined;
  let lockInvalid = false;
  if (names.length > 0) {
    const read = await readLock(root);
    lock = read.lock;
    lockInvalid = read.diagnostics.some((diagnostic) => diagnostic.severity === "error");
    diagnostics.push(...read.diagnostics);
  }

  if (lock !== undefined) {
    for (const name of names) {
      const schema = schemas.schemas[name];
      const baseline = lock.snapshots?.[name]?.schema;
      if (schema === undefined || baseline === undefined) continue;
      const entry = config.collections[name]!;
      for (const change of compareSchemas(schema, baseline, entry.schemaRenames ?? {})) {
        if (change.severity !== "error") continue;
        diagnostics.push({
          id: change.id,
          severity: entry.onSchemaChange === "warn" ? "warning" : "error",
          message: `Collection "${name}" field "${change.field}" ${change.message}`,
          pos: configPositions[name]!,
          help: `Update the records of "${name}", then run \`mizzen data snapshot ${name}\`, or set \`collections.${name}.onSchemaChange: warn\` in mizzen.yml.`,
        });
      }
    }
  }

  for (const name of names) {
    const entry = config.collections[name]!;
    if (entry.aggregate !== undefined) continue;
    const limits = dataLimitsOf(name, entry);
    const configPos = configPositions[name]!;
    const idField = entry.id ?? "id";
    const source = entry.source;

    /** Reads one source of the collection; `undefined` when a finding says why it cannot be read. */
    const acquire = async (one: string): Promise<Acquired | undefined> => {
      if (one.startsWith("npm:")) {
        if (lockInvalid) return undefined;
        const resolved = await resolveNpmSource(root, one);
        if (resolved.source === undefined) {
          diagnostics.push({ ...resolved.diagnostic!, pos: configPos });
          return undefined;
        }
        const display = resolved.source.display;
        const packageInfo = { name: resolved.source.name, version: resolved.source.version };
        let size: number;
        try {
          size = (await stat(resolved.source.file)).size;
        } catch {
          diagnostics.push({
            id: "data.source-missing",
            severity: "error",
            message: `Collection "${name}" reads ${display}, which cannot be read.`,
            pos: configPos,
            help: "Install the package, then run `mizzen data fetch`.",
          });
          return undefined;
        }
        const tooLarge = checkSourceBytes(name, display, size, limits);
        if (tooLarge !== undefined) {
          diagnostics.push(tooLarge);
          return undefined;
        }
        const pinned = lock?.sources[one];
        if (pinned === undefined) {
          diagnostics.push({
            id: "data.lock-missing",
            severity: "error",
            message: `Collection "${name}" reads "${one}", which has no entry in mizzen.lock.json.`,
            pos: configPos,
            help: "Run `mizzen data fetch` to pin the installed package.",
          });
          return undefined;
        }
        let bytes: Uint8Array;
        try {
          bytes = await readFile(resolved.source.file);
        } catch {
          diagnostics.push({
            id: "data.source-unreadable",
            severity: "error",
            message: `Collection "${name}" cannot read ${display}.`,
            pos: configPos,
            help: "Point the collection at a readable file inside the package.",
          });
          return undefined;
        }
        if (pinned.version !== resolved.source.version || pinned.bytes !== bytes.byteLength || pinned.sha256 !== sha256Of(bytes)) {
          diagnostics.push({
            id: "data.lock-mismatch",
            severity: "error",
            message: `Collection "${name}" reads "${one}", which no longer matches its lock entry.`,
            pos: configPos,
            help: "Run `mizzen data fetch` to pin the installed version again.",
          });
          return undefined;
        }
        return { display, text: new TextDecoder().decode(bytes), packageInfo, editable: false };
      }
      if (isAddress(one)) {
        if (lockInvalid) return undefined;
        const result = await readRemoteSource(root, one, lock ?? { version: 1, sources: {} }, limits);
        if (result.source === undefined) {
          diagnostics.push({ ...result.diagnostic!, pos: result.diagnostic!.pos ?? configPos });
          return undefined;
        }
        return { display: result.source.display, text: result.source.text, editable: false };
      }
      if (isExtractedSource(one)) {
        if (lockInvalid) return undefined;
        const result = await readLockedExtraction(root, name, entry, lock ?? emptyLock());
        if (result.records === undefined) {
          diagnostics.push({ ...result.diagnostic!, pos: result.diagnostic!.pos ?? configPos });
          return undefined;
        }
        return { display: one, lockedRecords: result.records, editable: false };
      }
      const file = resolve(root, one);
      const rel = relative(root, file);
      if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
        diagnostics.push({
          id: "data.source-outside-root",
          severity: "error",
          message: `Collection "${name}" reads "${one}", which is outside the site root.`,
          pos: configPos,
          help: "Keep a collection source inside the site.",
        });
        return undefined;
      }
      const display = rel.split(sep).join("/");
      // Only a file in the site that the author edits is editable; a download, extraction, or package file is not.
      const text = await localBytes(name, file, display, limits, diagnostics, configPos);
      return text === undefined ? undefined : { display, text, editable: true };
    };

    // A collection written with a list of sources is the files' records in list order; an id in two files is an error.
    const api = isApiSource(entry);
    const readRecords: DataRecord[] = [];
    const displays: string[] = [];
    const firstSeen = new Map<string, DataRecord>();
    let packageInfo: Collection["package"];
    let unreadable = false;
    for (const one of sourcesOf(entry)) {
      const got = await acquire(one);
      if (got === undefined) {
        unreadable = true;
        break;
      }
      displays.push(got.display);
      if (packageInfo === undefined) packageInfo = got.packageInfo;
      const fromFile = withSource(
        got.lockedRecords ?? readText(name, one, got.display, got.text ?? "", idField, diagnostics, api ? "json" : undefined, api ? undefined : entry.records),
        one,
        got.editable,
      );
      if (fromFile === undefined) {
        unreadable = true;
        break;
      }
      const added: DataRecord[] = [];
      for (const record of fromFile) {
        const earlier = firstSeen.get(record.id);
        if (earlier !== undefined && earlier.position.file !== record.position.file) {
          diagnostics.push({
            id: "data.duplicate-id",
            severity: "error",
            message: `Record "${record.id}" of "${name}" is in ${placeOf(earlier.position)} and in ${placeOf(record.position)}.`,
            pos: sourcePosOf(record.position),
            help: "Keep one record for each id across the files of a collection, or change one id.",
          });
          continue;
        }
        added.push(record);
      }
      for (const record of added) if (!firstSeen.has(record.id)) firstSeen.set(record.id, record);
      readRecords.push(...added);
    }
    if (unreadable) continue;
    const display = displays.join(", ");
    const records = applySchemaRenames(name, readRecords, entry.schemaRenames ?? {}, diagnostics);
    const tooMany = checkRecordCount(name, display, records.length, limits);
    if (tooMany !== undefined) {
      diagnostics.push(tooMany);
      continue;
    }
    diagnostics.push(...checkFieldSizes(name, records, limits));
    read += records.length;
    let kept: readonly DataRecord[] = records;
    const schema = schemas.schemas[name];
    const transform = entry.transform;
    const transforming = transform !== undefined && transform.steps.length > 0;
    const joining = entry.join !== undefined;
    if (joining) joined.add(name);
    if (!joining && transforming && schema !== undefined && transform?.validate === "before-and-after") {
      validateRecords(name, kept, schema, entry, !isApiSource(entry) && !isExtractedSource(source) ? formatOf(source) : "json", diagnostics, { stage: "input", keepInvalid: true });
    }
    let lastRuleByField: Readonly<Record<string, string>> = {};
    if (transforming) {
      const transformedRecords = transformRecords(kept, transform, {
        collection: name,
        pos: configPos,
        ...(options.onTransformEvent === undefined ? {} : { onEvent: options.onTransformEvent }),
      });
      kept = transformedRecords.records;
      lastRuleByField = transformedRecords.lastRuleByField;
      diagnostics.push(...transformedRecords.diagnostics);
      lastRuleByName[name] = lastRuleByField;
      transformed.add(name);
    }
    // A joined collection is validated after its sources are joined in, so its schema can describe the output contract.
    if (!joining) kept = finishCollection(name, entry, source, kept, schema, lastRuleByField, transforming);
    collections[name] = {
      name,
      source,
      records: kept,
      ...(packageInfo === undefined ? {} : { package: packageInfo }),
      ...(lock?.snapshots?.[name] === undefined ? {} : { snapshot: lock.snapshots[name]! }),
    };
  }

  diagnostics.push(
    ...applyJoins({
      collections,
      config,
      positions: configPositions,
      finish: (name, records) => {
        const entry = config.collections[name]!;
        return finishCollection(
          name,
          entry,
          entry.source,
          records,
          schemas.schemas[name],
          lastRuleByName[name] ?? {},
          transformed.has(name),
        );
      },
    }),
  );
  for (const name of names) {
    const entry = config.collections[name]!;
    if (entry.aggregate === undefined) continue;
    const configPos = collectionConfigPosition(root, name);
    const built = buildAggregate({
      name,
      source: entry.source,
      aggregate: entry.aggregate,
      sourceCollection: collections[entry.source],
      entry,
      sourceEntry: config.collections[entry.source],
      ...(config.asOf === undefined ? {} : { asOf: config.asOf }),
      pos: configPos,
    });
    diagnostics.push(...built.diagnostics);
    if (built.collection === undefined) continue;
    let kept = built.collection.records;
    const transform = entry.transform;
    if (transform !== undefined && transform.steps.length > 0) {
      kept = transformRecords(kept, transform, {
        collection: name,
        pos: configPos,
        ...(options.onTransformEvent === undefined ? {} : { onEvent: options.onTransformEvent }),
      }).records;
    }
    const schema = schemas.schemas[name];
    if (schema !== undefined) {
      const validated = validateRecords(name, kept, schema, entry, "yaml", diagnostics);
      kept = validated.records;
      skipped += validated.skipped;
    }
    checkUnique(name, kept, entry, diagnostics);
    kept = applyDates(name, kept, entry.dates ?? [], diagnostics);
    const derived = deriveRecords(name, kept, entry.derived, config.asOf, configPos);
    kept = derived.records;
    diagnostics.push(...derived.diagnostics);
    collections[name] = { ...built.collection, records: kept };
  }
  checkReferences(collections, config, diagnostics);
  const summary = skippedSummary(skipped);
  if (summary !== undefined) diagnostics.push(summary);

  // A collection's named knowledge field is read once its records are final. The field is dropped from the record's
  // fields here, so no page, feed, API response, or download carries it; only the parsed declaration remains.
  const withKnowledge = applyCollectionKnowledge(collections, config.collections, diagnostics);
  for (const name of Object.keys(withKnowledge)) collections[name] = withKnowledge[name]!;

  return {
    collections,
    diagnostics,
    stats: {
      collections: names.length,
      loaded: Object.keys(collections).length,
      read,
      kept: Object.values(collections).reduce((total, collection) => total + collection.records.length, 0),
      skipped,
      schemas: Object.keys(schemas.schemas).length,
      unchecked: schemas.unchecked,
    },
  };
}

/** SHA-256 of bytes, imported here to keep `collections.ts` independent of the lock's shape. */
function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
