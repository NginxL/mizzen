import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Diagnostic } from "../contracts/diagnostic.ts";
import type { RustdocLock } from "../contracts/surface.ts";
import type { SourcePos } from "../contracts/source.ts";
import { byCodePoint } from "../surface/contract.ts";
import { JsonPositionError, member, parseJsonWithPositions, type JsonNode } from "../surface/json-pos.ts";

const KINDS = new Set(["module", "struct", "union", "enum", "function", "type_alias", "constant", "static", "trait", "trait_alias", "macro", "proc_attribute", "proc_derive"]);
const IDENTIFIER = /^(?:r#)?[\p{ID_Start}_][\p{ID_Continue}]*$/u;

export interface RustdocItem {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly docs: string;
  readonly links: readonly { label: string; target?: string }[];
  readonly source: SourcePos;
  readonly deprecated: boolean;
}

export interface RustdocSnapshot {
  readonly lock: RustdocLock;
  readonly items: readonly RustdocItem[];
}

interface ReadResult {
  readonly snapshot?: RustdocSnapshot;
  readonly diagnostics: readonly Diagnostic[];
}

export function sameRustdocLock(left?: RustdocLock, right?: RustdocLock): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left !== null && right !== null && left.crate === right.crate && left.target === right.target && Array.isArray(left.features)
    && left.features.length === right.features.length && left.features.every((feature, index) => feature === right.features[index]);
}

function rustdocFileStart(file: string): SourcePos {
  return { file, line: 1, column: 1, endLine: 1, endColumn: 1 };
}

export async function readRustdoc(root: string, file: string): Promise<ReadResult> {
  let text: string;
  try {
    if (isAbsolute(file)) throw new Error("absolute path");
    const [site, path] = await Promise.all([realpath(root), realpath(resolve(root, file))]);
    const under = relative(site, path);
    if (under === ".." || under.startsWith(`..${sep}`) || isAbsolute(under)) throw new Error("outside site");
    text = await readFile(path, "utf8");
  } catch {
    return { diagnostics: [{ id: "rustdoc.input", severity: "error", message: `Cannot read rustdoc snapshot "${file}" inside the site.`, pos: rustdocFileStart(file) }] };
  }

  let rootNode: JsonNode;
  try {
    rootNode = parseJsonWithPositions(text, file, true);
  } catch (error) {
    const positioned = error instanceof JsonPositionError;
    return { diagnostics: [{ id: "rustdoc.json", severity: "error", message: positioned ? error.message : "Cannot parse rustdoc snapshot.", pos: positioned ? error.pos : rustdocFileStart(file) }] };
  }
  const diagnostics: Diagnostic[] = [];
  const report = (id: string, severity: "warning" | "error", message: string, at: JsonNode = rootNode): void => {
    diagnostics.push({ id: `rustdoc.${id}`, severity, message, pos: at.keySpan ?? at.span });
  };
  const payload = member(rootNode, "rustdoc");
  const envelope = member(rootNode, "version");
  const format = member(payload, "format_version");
  if (envelope?.value !== 1 || format?.value !== 56) {
    report("version", "error", "Expected snapshot version 1 and rustdoc format_version 56.", envelope?.value !== 1 ? envelope : format ?? payload);
    return { diagnostics };
  }
  const features = member(rootNode, "features");
  const featureNames = features?.items?.map((feature) => feature.value);
  if (featureNames === undefined || !featureNames.every((feature): feature is string => typeof feature === "string" && /^[\p{ID_Continue}.+-]+$/u.test(feature)) || new Set(featureNames).size !== featureNames.length) {
    report("features", "error", "Expected a list of unique enabled Cargo feature names.", features);
    return { diagnostics };
  }
  const index = member(payload, "index")?.members;
  const paths = member(payload, "paths")?.members;
  const target = member(member(payload, "target"), "triple")?.value;
  const rootId = member(payload, "root")?.value;
  const rootSummary = typeof rootId === "number" ? paths?.get(String(rootId)) : undefined;
  const crateId = member(rootSummary, "crate_id")?.value;
  const rootPath = member(rootSummary, "path")?.items;
  const crate = rootPath?.[0]?.value;
  if (index === undefined || paths === undefined || typeof crateId !== "number" || rootPath?.length !== 1 || typeof crate !== "string" || !IDENTIFIER.test(crate)
    || member(rootSummary, "kind")?.value !== "module" || typeof target !== "string" || target.trim() === "" || member(payload, "includes_private")?.value !== false) {
    report("input", "error", "Expected a public rustdoc export with a root module, target triple, index and paths.", payload);
    return { diagnostics };
  }

  const entries = new Map<string, { id: string; name: string; kind: string; node: JsonNode }>();
  const seen = new Set<string>();
  for (const key of [...paths.keys()].sort(byCodePoint)) {
    const summary = paths.get(key)!;
    if (member(summary, "crate_id")?.value !== crateId) continue;
    const kind = member(summary, "kind")?.value;
    const path = member(summary, "path")?.items?.map((part) => part.value);
    const node = index.get(key);
    if (typeof kind !== "string" || path === undefined || path[0] !== crate || !path.every((part): part is string => typeof part === "string")) {
      report("item", "error", `Invalid local item summary for rustdoc ID ${key}.`, summary);
      continue;
    }
    const name = path.join("::");
    if (!KINDS.has(kind) || node === undefined) {
      report("unsupported", "warning", `Skipped ${kind} ${name}: no supported public item body.`, summary);
      continue;
    }
    if (!path.every((part) => IDENTIFIER.test(part))) {
      report("item", "error", `Invalid canonical path for rustdoc ID ${key}.`, summary);
      continue;
    }
    const id = `symbol:rustdoc:${kind}:${name}`;
    if (seen.has(id)) {
      report("duplicate", "error", `Duplicate rustdoc identity ${id}.`, summary);
      continue;
    }
    seen.add(id);
    entries.set(key, { id, name, kind, node });
  }
  if (!entries.has(String(rootId))) report("input", "error", "The rustdoc root module has no supported body.", rootSummary);
  for (const key of [...index.keys()].sort(byCodePoint)) {
    const node = index.get(key)!;
    if (member(node, "crate_id")?.value === crateId && !paths.has(key)) {
      const kind = member(node, "inner")?.members?.keys().next().value ?? "item";
      report("unsupported", "warning", `Skipped ${kind} ${JSON.stringify(member(node, "name")?.value ?? key)}: no public canonical path.`, node);
    }
  }

  const items: RustdocItem[] = [];
  for (const [key, entry] of [...entries].sort(([, a], [, b]) => byCodePoint(a.id, b.id))) {
    const { id, name, kind, node } = entry;
    const doc = member(node, "docs");
    const linked = member(node, "links");
    if (!/^(?:0|[1-9]\d*)$/u.test(key) || member(node, "id")?.value !== Number(key) || member(node, "crate_id")?.value !== crateId
      || (doc?.value !== null && typeof doc?.value !== "string") || linked?.members === undefined) {
      report("item", "error", `Invalid rustdoc item body for ${name}.`, node);
      continue;
    }
    const links: RustdocItem["links"][number][] = [];
    for (const [label, link] of [...linked.members].sort(([a], [b]) => byCodePoint(a, b))) {
      if (typeof link.value !== "number" || !Number.isInteger(link.value) || link.value < 0) {
        report("item", "error", `Invalid rustdoc link ID for ${name}.`, link);
        continue;
      }
      const targetId = entries.get(String(link.value))?.id;
      if (targetId === undefined) report("link", "warning", `Unresolved rustdoc reference ${JSON.stringify(label)} in ${name}.`, link);
      links.push({ label, ...(targetId === undefined ? {} : { target: targetId }) });
    }
    items.push({ id, name, kind, docs: typeof doc.value === "string" ? doc.value.replace(/\r\n?/g, "\n") : "", links, source: node.keySpan ?? node.span, deprecated: member(node, "deprecation")?.value != null });
  }
  if (diagnostics.some(({ severity }) => severity === "error")) return { diagnostics };
  return { snapshot: { lock: { crate, target, features: featureNames.sort(byCodePoint) }, items }, diagnostics };
}
