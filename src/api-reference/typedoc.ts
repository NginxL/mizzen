import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Diagnostic } from "../contracts/diagnostic.ts";
import type { SourcePos } from "../contracts/source.ts";
import { byCodePoint } from "../surface/contract.ts";
import { JsonPositionError, member, parseJsonWithPositions, type JsonNode } from "../surface/json-pos.ts";

const KIND_NAMES = new Map<number, string>([
  [2, "module"],
  [4, "module"],
  [8, "enum"],
  [16, "enum-member"],
  [32, "variable"],
  [64, "function"],
  [128, "class"],
  [256, "interface"],
  [512, "constructor"],
  [1024, "property"],
  [2048, "method"],
  [262144, "accessor"],
  [2097152, "type"],
]);

const CALLABLE_KINDS = new Set(["function", "method", "constructor"]);
const CONTAINER_KINDS = new Set(["module", "class", "interface", "enum"]);

export interface TypeDocSourceSpan {
  readonly fileName: string;
  readonly line: number;
  readonly character?: number;
  readonly url?: string;
}

export interface TypeDocLink {
  readonly label: string;
  readonly target?: string;
}

export interface TypeDocItem {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly signature: string;
  readonly parent?: string;
  readonly docs: string;
  readonly extendsList: readonly string[];
  readonly implementsList: readonly string[];
  readonly sources: readonly TypeDocSourceSpan[];
  readonly links: readonly TypeDocLink[];
  readonly source: SourcePos;
  readonly deprecated: boolean;
}

export interface TypeDocSnapshot {
  readonly project: string;
  readonly schemaVersion: string;
  readonly items: readonly TypeDocItem[];
}

interface ReadResult {
  readonly snapshot?: TypeDocSnapshot;
  readonly diagnostics: readonly Diagnostic[];
}

interface PendingLink {
  readonly label: string;
  readonly targetId?: number;
  readonly targetName?: string;
  readonly node: JsonNode;
}

function fileStart(file: string): SourcePos {
  return { file, line: 1, column: 1, endLine: 1, endColumn: 1 };
}

function formatType(node: JsonNode | undefined): string {
  if (node === undefined || node.members === undefined) return "unknown";
  const kind = member(node, "type")?.value;
  if (kind === "intrinsic" || kind === "literal") {
    const val = member(node, "name")?.value ?? member(node, "value")?.value;
    return typeof val === "string" ? val : JSON.stringify(val ?? "unknown");
  }
  if (kind === "reference") {
    const name = member(node, "name")?.value;
    const args = member(node, "typeArguments")?.items;
    const base = typeof name === "string" && name !== "" ? name : "unknown";
    return args && args.length > 0 ? `${base}<${args.map(formatType).join(", ")}>` : base;
  }
  if (kind === "array") return `${formatType(member(node, "elementType"))}[]`;
  if (kind === "union") return (member(node, "types")?.items ?? []).map(formatType).join(" | ") || "never";
  if (kind === "intersection") return (member(node, "types")?.items ?? []).map(formatType).join(" & ") || "unknown";
  if (kind === "tuple") return `[${(member(node, "elements")?.items ?? []).map(formatType).join(", ")}]`;
  if (kind === "reflection") return "object";
  const name = member(node, "name")?.value;
  return typeof name === "string" && name !== "" ? name : "unknown";
}

function collectTypeLinks(node: JsonNode | undefined, out: PendingLink[]): void {
  if (node === undefined || node.members === undefined) return;
  const kind = member(node, "type")?.value;
  if (kind === "reference") {
    const name = member(node, "name")?.value;
    const target = member(node, "target")?.value;
    if (typeof name === "string" && name !== "" && typeof target === "number") {
      out.push({ label: name, targetId: target, node });
    }
    for (const arg of member(node, "typeArguments")?.items ?? []) collectTypeLinks(arg, out);
  } else if (kind === "array") {
    collectTypeLinks(member(node, "elementType"), out);
  } else if (kind === "union" || kind === "intersection") {
    for (const item of member(node, "types")?.items ?? []) collectTypeLinks(item, out);
  } else if (kind === "tuple") {
    for (const item of member(node, "elements")?.items ?? []) collectTypeLinks(item, out);
  }
}

function readComment(node: JsonNode | undefined, links: PendingLink[]): { docs: string; deprecated: boolean } {
  if (node === undefined || node.members === undefined) return { docs: "", deprecated: false };
  const parts: string[] = [];
  for (const part of member(node, "summary")?.items ?? []) {
    const kind = member(part, "kind")?.value;
    const text = member(part, "text")?.value;
    if (typeof text !== "string") continue;
    parts.push(text);
    if (kind === "inline-tag" && member(part, "tag")?.value === "@link") {
      const target = member(part, "target")?.value;
      const label = text.trim();
      if (typeof target === "number") links.push({ label, targetId: target, node: part });
      else if (typeof target === "string" && target !== "") links.push({ label, targetName: target, node: part });
      else if (label !== "") links.push({ label, targetName: label, node: part });
    }
  }
  const blockTags = member(node, "blockTags")?.items ?? [];
  let deprecated = false;
  for (const block of blockTags) {
    const tag = member(block, "tag")?.value;
    if (tag === "@deprecated") deprecated = true;
    if (tag === "@see") {
      for (const part of member(block, "content")?.items ?? []) {
        const text = member(part, "text")?.value;
        const target = member(part, "target")?.value;
        if (typeof text === "string" && text.trim() !== "") {
          if (typeof target === "number") links.push({ label: text.trim(), targetId: target, node: part });
          else links.push({ label: text.trim(), targetName: typeof target === "string" && target !== "" ? target : text.trim(), node: part });
        }
      }
    }
  }
  return { docs: parts.join("").replace(/\r\n?/g, "\n").trim(), deprecated };
}

function readSources(node: JsonNode, fqn: string, report: (id: string, severity: "warning" | "error", message: string, at?: JsonNode) => void): TypeDocSourceSpan[] | undefined {
  const raw = member(node, "sources");
  if (raw === undefined) return [];
  if (raw.items === undefined) {
    report("item", "error", `Expected sources array for ${fqn}.`, raw);
    return undefined;
  }
  const out: TypeDocSourceSpan[] = [];
  for (const entry of raw.items) {
    const fileName = member(entry, "fileName")?.value;
    const line = member(entry, "line")?.value;
    const character = member(entry, "character")?.value;
    const url = member(entry, "url")?.value;
    if (typeof fileName !== "string" || fileName === "" || typeof line !== "number" || !Number.isInteger(line) || line < 1) {
      report("item", "error", `Invalid source span in ${fqn}.`, entry);
      continue;
    }
    out.push({
      fileName,
      line,
      ...(typeof character === "number" && Number.isInteger(character) && character >= 0 ? { character } : {}),
      ...(typeof url === "string" && url !== "" ? { url } : {}),
    });
  }
  return out;
}

export async function readTypeDoc(root: string, file: string): Promise<ReadResult> {
  let text: string;
  try {
    if (isAbsolute(file)) throw new Error("absolute path");
    const [site, path] = await Promise.all([realpath(root), realpath(resolve(root, file))]);
    const under = relative(site, path);
    if (under === ".." || under.startsWith(`..${sep}`) || isAbsolute(under)) throw new Error("outside site");
    text = await readFile(path, "utf8");
  } catch {
    return { diagnostics: [{ id: "typedoc.input", severity: "error", message: `Cannot read TypeDoc snapshot "${file}" inside the site.`, pos: fileStart(file) }] };
  }

  let rootNode: JsonNode;
  try {
    rootNode = parseJsonWithPositions(text, file, true);
  } catch (error) {
    const positioned = error instanceof JsonPositionError;
    return { diagnostics: [{ id: "typedoc.json", severity: "error", message: positioned ? error.message : "Cannot parse TypeDoc snapshot.", pos: positioned ? error.pos : fileStart(file) }] };
  }

  const diagnostics: Diagnostic[] = [];
  const report = (id: string, severity: "warning" | "error", message: string, at: JsonNode = rootNode): void => {
    diagnostics.push({ id: `typedoc.${id}`, severity, message, pos: at.keySpan ?? at.span });
  };

  const version = member(rootNode, "version");
  const payload = member(rootNode, "typedoc");
  const schemaVersion = member(payload, "schemaVersion");
  if (version?.value !== 1 || schemaVersion?.value !== "2.0") {
    report("version", "error", 'Expected snapshot version 1 and typedoc.schemaVersion "2.0".', version?.value !== 1 ? version : schemaVersion ?? payload);
    return { diagnostics };
  }

  const projectName = member(payload, "name")?.value;
  const projectKind = member(payload, "kind")?.value;
  const topChildren = member(payload, "children")?.items;
  if (typeof projectName !== "string" || projectName.trim() === "" || projectKind !== 1 || topChildren === undefined) {
    report("input", "error", "Expected typedoc project root with name, kind 1, and children array.", payload);
    return { diagnostics };
  }

  const byNumericId = new Map<number, string>();
  const byName = new Map<string, string>();
  const seen = new Set<string>();
  const rawEntries: (Omit<TypeDocItem, "links"> & { pendingLinks: PendingLink[] })[] = [];

  const visit = (node: JsonNode, scope: string, parentId: string | undefined): void => {
    const numId = member(node, "id")?.value;
    const name = member(node, "name")?.value;
    const rawKind = member(node, "kind")?.value;
    if (typeof numId !== "number" || !Number.isInteger(numId) || typeof name !== "string" || name.trim() === "" || typeof rawKind !== "number") {
      report("item", "error", "Invalid TypeDoc reflection entry.", node);
      return;
    }
    const fqn = scope === "" ? name : `${scope}.${name}`;
    const kind = KIND_NAMES.get(rawKind);
    if (kind === undefined) {
      report("unsupported", "warning", `Skipped ${fqn} (kind ${rawKind}): unsupported TypeDoc reflection kind.`, node);
      return;
    }

    const sources = readSources(node, fqn, report);
    if (sources === undefined) return;

    const pendingLinks: PendingLink[] = [];
    const extendsList: string[] = [];
    const implementsList: string[] = [];
    for (const ext of member(node, "extendedTypes")?.items ?? []) {
      extendsList.push(formatType(ext));
      collectTypeLinks(ext, pendingLinks);
    }
    for (const impl of member(node, "implementedTypes")?.items ?? []) {
      implementsList.push(formatType(impl));
      collectTypeLinks(impl, pendingLinks);
    }

    const signatures = member(node, "signatures")?.items;
    if (CALLABLE_KINDS.has(kind) && signatures !== undefined && signatures.length > 0) {
      for (const sigNode of signatures) {
        const sigId = member(sigNode, "id")?.value;
        const params = (member(sigNode, "parameters")?.items ?? []).map((param) => {
          const paramName = member(param, "name")?.value;
          const paramTypeNode = member(param, "type");
          collectTypeLinks(paramTypeNode, pendingLinks);
          return {
            name: typeof paramName === "string" ? paramName : "arg",
            type: formatType(paramTypeNode),
          };
        });
        const retNode = member(sigNode, "type");
        collectTypeLinks(retNode, pendingLinks);
        const retType = formatType(retNode);
        const paramKey = params.map((p) => p.type).join(",");
        const id = `symbol:typedoc:${kind}:${fqn}(${paramKey})`;
        if (seen.has(id)) {
          report("duplicate", "error", `Duplicate TypeDoc identity ${id}.`, sigNode);
          continue;
        }
        seen.add(id);
        if (typeof sigId === "number") byNumericId.set(sigId, id);
        byNumericId.set(numId, byNumericId.get(numId) ?? id);
        byName.set(fqn, byName.get(fqn) ?? id);
        byName.set(name, byName.get(name) ?? id);
        const sigLinks: PendingLink[] = [];
        const comment = readComment(member(sigNode, "comment") ?? member(node, "comment"), sigLinks);
        const signature = `${kind} ${fqn}(${params.map((p) => `${p.name}: ${p.type}`).join(", ")}): ${retType}`;
        rawEntries.push({
          id,
          name: `${fqn}(${paramKey})`,
          kind,
          signature,
          ...(parentId === undefined ? {} : { parent: parentId }),
          docs: comment.docs,
          extendsList,
          implementsList,
          sources,
          source: sigNode.keySpan ?? sigNode.span,
          deprecated: comment.deprecated,
          pendingLinks: [...pendingLinks, ...sigLinks],
        });
      }
      return;
    }

    const id = `symbol:typedoc:${kind}:${fqn}`;
    if (seen.has(id)) {
      report("duplicate", "error", `Duplicate TypeDoc identity ${id}.`, node);
      return;
    }
    seen.add(id);
    byNumericId.set(numId, id);
    byName.set(fqn, id);
    byName.set(name, byName.get(name) ?? id);

    const typeNode = member(node, "type");
    collectTypeLinks(typeNode, pendingLinks);
    const comment = readComment(member(node, "comment"), pendingLinks);
    const heritage = [
      ...(extendsList.length > 0 ? [`extends ${extendsList.join(", ")}`] : []),
      ...(implementsList.length > 0 ? [`implements ${implementsList.join(", ")}`] : []),
    ].join(" ");
    const signature = kind === "type" || kind === "variable" || kind === "property" || kind === "accessor"
      ? `${kind} ${fqn}: ${formatType(typeNode)}`
      : `${kind} ${fqn}${heritage === "" ? "" : ` ${heritage}`}`;

    rawEntries.push({
      id,
      name: fqn,
      kind,
      signature,
      ...(parentId === undefined ? {} : { parent: parentId }),
      docs: comment.docs,
      extendsList,
      implementsList,
      sources,
      source: node.keySpan ?? node.span,
      deprecated: comment.deprecated,
      pendingLinks,
    });

    if (CONTAINER_KINDS.has(kind)) {
      for (const child of member(node, "children")?.items ?? []) visit(child, fqn, id);
    }
  };

  for (const child of topChildren) visit(child, "", undefined);
  if (diagnostics.some(({ severity }) => severity === "error")) return { diagnostics };

  const items: TypeDocItem[] = rawEntries
    .sort((a, b) => byCodePoint(a.id, b.id))
    .map(({ pendingLinks, ...rest }) => {
      const seenLinks = new Set<string>();
      const links: TypeDocLink[] = [];
      for (const link of pendingLinks) {
        const resolved = (link.targetId !== undefined ? byNumericId.get(link.targetId) : undefined)
          ?? (link.targetName !== undefined ? byName.get(link.targetName) : undefined);
        const key = `${link.label}\0${resolved ?? ""}`;
        if (seenLinks.has(key)) continue;
        seenLinks.add(key);
        if (resolved === undefined) {
          report("link", "warning", `Unresolved TypeDoc reference ${JSON.stringify(link.label)} in ${rest.name}.`, link.node);
          links.push({ label: link.label });
        } else {
          links.push({ label: link.label, target: resolved });
        }
      }
      links.sort((a, b) => byCodePoint(a.label, b.label) || byCodePoint(a.target ?? "", b.target ?? ""));
      return { ...rest, links };
    });

  return { snapshot: { project: projectName.trim(), schemaVersion: "2.0", items }, diagnostics };
}
