import { isMap, isNode, isSeq, parseDocument, type Node } from "yaml";
import type { AlgoliaMigration, Diagnostic, MigratedSearchDocument } from "../contracts/index.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { keyText, lineIndex, mappingPairs, nodePos, sourcePosOf, spanOf } from "../data/positions.ts";
import { sortedCounts } from "../outputs/search-facets.ts";
import { indexOf } from "../outputs/search-index.ts";
import { byCodePoint } from "../outputs/search-shared.ts";
import { diffIndex } from "../outputs/search-sync.ts";

export const ALGOLIA_SOURCE = "algolia.json";
export const ALGOLIA_ARTIFACT = "search-migration.json";
const FORMAT = "mizzen-algolia-migration";
const EXPORT_FIELDS = ["version", "index", "records"];
const RECORD_FIELDS = ["objectID", "url", "title", "content", "lang", "hierarchy", "facets"];

type Report = (code: string, message: string, node?: Node, severity?: Diagnostic["severity"]) => void;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function safeUrl(value: unknown): value is string {
  if (!text(value) || /[\\\s\u0000-\u001f\u007f]/u.test(value) || /^[^#]*\?/u.test(value)) return false;
  if (value.startsWith("/") && !value.startsWith("//")) return true;
  const url = URL.parse(value);
  return /^https?:\/\//iu.test(value) && url !== null && url.username === "" && url.password === "";
}

function language(value: unknown): value is string {
  if (!text(value)) return false;
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
}

function fieldNodes(node: Node): Map<string | undefined, unknown> {
  return new Map(mappingPairs(node).map((pair) => [keyText(pair), pair.value]));
}

function reportUnsupported(node: Node, allowed: readonly string[], report: Report): void {
  for (const pair of mappingPairs(node)) {
    if (!allowed.includes(keyText(pair) ?? "")) {
      report("unsupported", "An unsupported field was omitted.", isNode(pair.key) ? pair.key : node, "warning");
    }
  }
}

function hierarchyOf(value: unknown): MigratedSearchDocument["hierarchy"] | undefined {
  if (!object(value)) return undefined;
  const levels: { level: number; title: string }[] = [];
  for (const [key, title] of Object.entries(value)) {
    if (!/^lvl[0-6]$/u.test(key) || (title !== null && !text(title))) return undefined;
    if (title !== null) levels.push({ level: Number(key.slice(3)), title });
  }
  return levels.sort((a, b) => a.level - b.level);
}

function facetsOf(value: unknown): MigratedSearchDocument["facets"] | undefined {
  if (!object(value)) return undefined;
  const facets: Record<string, readonly string[]> = Object.create(null);
  for (const name of Object.keys(value).sort(byCodePoint)) {
    const entry = value[name];
    const values = typeof entry === "string" ? [entry] : entry;
    if (!/^[a-zA-Z][a-zA-Z0-9_.-]*$/u.test(name) || !Array.isArray(values) || !values.every(text)) return undefined;
    if (/(?:apikey|credential|password|secret|token|authorization)/iu.test(name.replace(/[_.-]/gu, ""))) return undefined;
    if (values.length > 0) facets[name] = [...new Set(values)].sort(byCodePoint);
  }
  return facets;
}

function documentOf(value: unknown, node: Node, report: Report): MigratedSearchDocument | undefined {
  if (!object(value) || !isMap(node)) {
    report("record", "Each record must be an object.", node);
    return undefined;
  }
  const fields = fieldNodes(node);
  const invalid = (name: string, message: string): void => {
    const field = fields.get(name);
    report("record", message, isNode(field) ? field : node);
  };
  const { objectID, url, title, content, lang } = value;
  const hierarchy = hierarchyOf(value.hierarchy === undefined ? {} : value.hierarchy);
  const facets = facetsOf(value.facets === undefined ? {} : value.facets);
  reportUnsupported(node, RECORD_FIELDS, report);
  if (hierarchy === undefined) invalid("hierarchy", "Hierarchy must map lvl0 through lvl6 to non-empty strings or null.");
  if (facets === undefined) invalid("facets", "Facets must map named fields to strings or lists of strings.");
  if (!text(objectID)) invalid("objectID", "objectID must be a non-empty string.");
  if (!safeUrl(url)) invalid("url", "Use a site-root path or HTTP(S) URL without credentials or a query.");
  if (title !== undefined && !text(title)) invalid("title", "title must be a non-empty string when present.");
  if (content !== undefined && content !== null && typeof content !== "string") invalid("content", "content must be a string or null.");
  if (lang !== undefined && !language(lang)) invalid("lang", "lang must be a language tag supported by Intl.getCanonicalLocales.");
  const heading = text(title) ? title : hierarchy?.at(-1)?.title;
  if (heading === undefined) invalid("title", "Provide a title or at least one hierarchy heading.");
  if (typeof objectID !== "string" || typeof url !== "string" || heading === undefined || hierarchy === undefined || facets === undefined) return undefined;
  return {
    id: objectID, url, block: null, lang: typeof lang === "string" ? lang : "und", version: null,
    visibility: "public", title: heading, text: typeof content === "string" ? content : "", hierarchy, facets,
  };
}

function countFacets(documents: readonly MigratedSearchDocument[]): AlgoliaMigration["facets"] {
  const counts = new Map<string, Record<string, number>>();
  for (const document of documents) {
    for (const [name, values] of Object.entries(document.facets)) {
      let facet = counts.get(name);
      if (facet === undefined) {
        facet = Object.create(null) as Record<string, number>;
        counts.set(name, facet);
      }
      for (const value of values) facet[value] = (facet[value] ?? 0) + 1;
    }
  }
  return Object.fromEntries([...counts.keys()].sort(byCodePoint).map((name) => [name, sortedCounts(counts.get(name)!)]));
}

/** Reads the prior lock, checking both digests before using its IDs. Locks detect changes, not authenticity. */
function previousOf(source: string, index: string): AlgoliaMigration | undefined {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (!object(value) || value.version !== 1 || value.format !== FORMAT || !object(value.manifest) || !object(value.search)) return undefined;
  const { digest, ...manifest } = value.manifest;
  const { documents } = value.search;
  if (manifest.index !== index || value.search.version !== 1 || !Array.isArray(documents)) return undefined;
  let previousId: string | undefined;
  for (const document of documents as unknown[]) {
    if (!object(document) || !text(document.id) || (previousId !== undefined && byCodePoint(previousId, document.id) >= 0)) return undefined;
    previousId = document.id;
  }
  if (value.search.digest !== sha256(canonicalJson(documents)) || digest !== sha256(canonicalJson({ ...value, manifest }))) return undefined;
  return value as unknown as AlgoliaMigration;
}

export function algoliaMigration(source: string, baseline?: string): {
  readonly artifact?: AlgoliaMigration;
  readonly diagnostics: readonly Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];
  const lines = lineIndex(source);
  const report: Report = (code, message, node, severity = "error") => {
    const pos = node === undefined ? spanOf(lines, ALGOLIA_SOURCE, 0, 0) : nodePos(lines, ALGOLIA_SOURCE, node);
    diagnostics.push({ id: `algolia.${code}`, severity, message, pos: sourcePosOf(pos) });
  };
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    const message = (error as Error).message;
    const position = /\bposition (\d+) \(line \d+ column \d+\)$/u.exec(message)?.[1];
    const offset = position === undefined ? (message === "Unexpected end of JSON input" ? source.length : 0) : Number(position);
    diagnostics.push({
      id: "algolia.json", severity: "error", message: "The export must be valid JSON.",
      pos: sourcePosOf(spanOf(lines, ALGOLIA_SOURCE, offset, offset)),
    });
    return { diagnostics };
  }
  // Strict JSON supplies the values; the positioned parser supplies spans and detects duplicate keys.
  const parsed = parseDocument(source, { schema: "json" });
  const parseError = parsed.errors[0];
  if (parseError !== undefined) {
    const [start, end] = parseError.pos;
    diagnostics.push({
      id: "algolia.json", severity: "error", message: "The export must be JSON with unique keys.",
      pos: sourcePosOf(spanOf(lines, ALGOLIA_SOURCE, start, end)),
    });
    return { diagnostics };
  }
  const root = parsed.contents;
  if (!object(value) || !isMap(root)) {
    report("export", "The export must be a versioned object.");
    return { diagnostics };
  }
  reportUnsupported(root, EXPORT_FIELDS, report);
  const fields = fieldNodes(root);
  const version = fields.get("version");
  const index = fields.get("index");
  const records = fields.get("records");
  if (value.version !== 1) report("version", "Only Algolia export version 1 is supported.", isNode(version) ? version : root);
  if (!text(value.index)) report("export", "index must be a non-empty string.", isNode(index) ? index : root);
  if (!Array.isArray(value.records) || !isSeq(records)) report("export", "records must be a complete snapshot array.", isNode(records) ? records : root);
  if (value.version !== 1 || !text(value.index) || !Array.isArray(value.records) || !isSeq(records)) return { diagnostics };

  const documents: MigratedSearchDocument[] = [];
  const ids = new Set<string>();
  for (const [position, entry] of value.records.entries()) {
    const node = records.items[position];
    if (!isNode(node)) continue;
    const document = documentOf(entry, node, report);
    if (document === undefined) continue;
    if (ids.has(document.id)) {
      const id = fieldNodes(node).get("objectID");
      report("duplicate", "objectID must be unique within the snapshot.", isNode(id) ? id : node);
    }
    ids.add(document.id);
    documents.push(document);
  }
  const previous = baseline === undefined ? undefined : previousOf(baseline, value.index);
  if (baseline !== undefined && previous === undefined) {
    diagnostics.push({
      id: "algolia.previous", severity: "error", message: "Use an intact version 1 artifact from the same index.",
      pos: { file: ALGOLIA_ARTIFACT, line: 1, column: 1, endLine: 1, endColumn: 1 },
    });
  }
  if (diagnostics.some((finding) => finding.severity === "error")) return { diagnostics };

  documents.sort((a, b) => byCodePoint(a.id, b.id));
  const search = indexOf([], documents);
  const manifest = {
    index: value.index,
    previous: previous?.manifest.digest ?? null,
    deleted: diffIndex(previous?.search, search).deleted,
  };
  const payload = { version: 1, format: FORMAT, search, facets: countFacets(documents), manifest } as const;
  return { artifact: { ...payload, manifest: { ...manifest, digest: sha256(canonicalJson(payload)) } }, diagnostics };
}
