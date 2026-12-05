import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Diagnostic } from "../contracts/diagnostic.ts";
import type { SourcePos } from "../contracts/source.ts";
import { byCodePoint } from "../surface/contract.ts";
import { JsonPositionError, member, parseJsonWithPositions, type JsonNode } from "../surface/json-pos.ts";

const CLASS_KINDS = new Set(["class", "interface", "enum", "record", "annotation"]);
const COMMON_TAGS = new Set(["param", "return", "throws", "exception", "deprecated", "since", "see", "author", "version"]);
const JAVA_PKG = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/u;
const JAVA_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export interface JavadocTag {
  readonly tag: string;
  readonly name?: string;
  readonly text: string;
}

export interface JavadocLink {
  readonly label: string;
  readonly target?: string;
}

export interface JavadocItem {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly signature: string;
  readonly parent?: string;
  readonly docs: string;
  readonly tags: readonly JavadocTag[];
  readonly links: readonly JavadocLink[];
  readonly source: SourcePos;
  readonly deprecated: boolean;
}

export interface JavadocSnapshot {
  readonly spec: number;
  readonly items: readonly JavadocItem[];
}

interface ReadResult {
  readonly snapshot?: JavadocSnapshot;
  readonly diagnostics: readonly Diagnostic[];
}

function fileStart(file: string): SourcePos {
  return { file, line: 1, column: 1, endLine: 1, endColumn: 1 };
}

export async function readJavadoc(root: string, file: string): Promise<ReadResult> {
  let text: string;
  try {
    if (isAbsolute(file)) throw new Error("absolute path");
    const [site, path] = await Promise.all([realpath(root), realpath(resolve(root, file))]);
    const under = relative(site, path);
    if (under === ".." || under.startsWith(`..${sep}`) || isAbsolute(under)) throw new Error("outside site");
    text = await readFile(path, "utf8");
  } catch {
    return { diagnostics: [{ id: "javadoc.input", severity: "error", message: `Cannot read Javadoc snapshot "${file}" inside the site.`, pos: fileStart(file) }] };
  }

  let rootNode: JsonNode;
  try {
    rootNode = parseJsonWithPositions(text, file, true);
  } catch (error) {
    const positioned = error instanceof JsonPositionError;
    return { diagnostics: [{ id: "javadoc.json", severity: "error", message: positioned ? error.message : "Cannot parse Javadoc snapshot.", pos: positioned ? error.pos : fileStart(file) }] };
  }

  const diagnostics: Diagnostic[] = [];
  const report = (id: string, severity: "warning" | "error", message: string, at: JsonNode = rootNode): void => {
    diagnostics.push({ id: `javadoc.${id}`, severity, message, pos: at.keySpan ?? at.span });
  };

  const version = member(rootNode, "version");
  const payload = member(rootNode, "javadoc");
  const spec = member(payload, "spec");
  if (version?.value !== 1 || typeof spec?.value !== "number" || !Number.isInteger(spec.value) || spec.value < 17 || spec.value > 24) {
    report("version", "error", "Expected snapshot version 1 and javadoc.spec between 17 and 24.", version?.value !== 1 ? version : spec ?? payload);
    return { diagnostics };
  }

  const packages = member(payload, "packages")?.items;
  const classes = member(payload, "classes")?.items;
  const methods = member(payload, "methods")?.items;
  if (packages === undefined || classes === undefined || methods === undefined) {
    report("input", "error", "Expected javadoc.packages, javadoc.classes, and javadoc.methods arrays.", payload);
    return { diagnostics };
  }

  const byRef = new Map<string, string>();
  const seen = new Set<string>();
  const rawEntries: {
    id: string;
    name: string;
    kind: string;
    signature: string;
    parent?: string;
    docs: string;
    tags: JavadocTag[];
    linkNodes: readonly { label: string; target: string; node: JsonNode }[];
    source: SourcePos;
    deprecated: boolean;
  }[] = [];

  const readTags = (node: JsonNode, fqn: string): JavadocTag[] | undefined => {
    const list = member(node, "tags")?.items;
    if (list === undefined) {
      report("item", "error", `Expected tags array for ${fqn}.`, node);
      return undefined;
    }
    const out: JavadocTag[] = [];
    for (const entry of list) {
      const tag = member(entry, "tag")?.value;
      const tagText = member(entry, "text")?.value;
      const tagName = member(entry, "name")?.value;
      if (typeof tag !== "string" || typeof tagText !== "string" || (tagName !== undefined && typeof tagName !== "string")) {
        report("item", "error", `Invalid Javadoc tag in ${fqn}.`, entry);
        continue;
      }
      if (!COMMON_TAGS.has(tag)) {
        report("unsupported", "warning", `Skipped @${tag} tag in ${fqn}: unsupported Javadoc tag.`, entry);
        continue;
      }
      out.push({ tag, ...(tagName === undefined ? {} : { name: tagName }), text: tagText.replace(/\r\n?/g, "\n") });
    }
    return out;
  };

  const readLinks = (node: JsonNode, fqn: string): { label: string; target: string; node: JsonNode }[] | undefined => {
    const list = member(node, "links")?.items;
    if (list === undefined) {
      report("item", "error", `Expected links array for ${fqn}.`, node);
      return undefined;
    }
    const out: { label: string; target: string; node: JsonNode }[] = [];
    for (const entry of list) {
      const label = member(entry, "label")?.value;
      const target = member(entry, "target")?.value;
      if (typeof label !== "string" || label === "" || typeof target !== "string" || target === "") {
        report("item", "error", `Invalid Javadoc link in ${fqn}.`, entry);
        continue;
      }
      out.push({ label, target, node: entry });
    }
    return out;
  };

  const addEntry = (
    ref: string,
    id: string,
    name: string,
    kind: string,
    signature: string,
    parent: string | undefined,
    node: JsonNode,
  ): void => {
    if (seen.has(id)) {
      report("duplicate", "error", `Duplicate Javadoc identity ${id}.`, node);
      return;
    }
    const docs = member(node, "docs")?.value;
    if (typeof docs !== "string") {
      report("item", "error", `Invalid Javadoc docs for ${name}.`, node);
      return;
    }
    const tags = readTags(node, name);
    const linkNodes = readLinks(node, name);
    if (tags === undefined || linkNodes === undefined) return;
    seen.add(id);
    byRef.set(ref, id);
    rawEntries.push({
      id,
      name,
      kind,
      signature,
      ...(parent === undefined ? {} : { parent }),
      docs: docs.replace(/\r\n?/g, "\n"),
      tags,
      linkNodes,
      source: node.keySpan ?? node.span,
      deprecated: tags.some(({ tag }) => tag === "deprecated"),
    });
  };

  for (const node of packages) {
    const name = member(node, "name")?.value;
    if (typeof name !== "string" || !JAVA_PKG.test(name)) {
      report("item", "error", "Invalid Javadoc package name.", node);
      continue;
    }
    addEntry(name, `symbol:javadoc:package:${name}`, name, "package", `package ${name}`, undefined, node);
  }

  for (const node of classes) {
    const pkg = member(node, "package")?.value;
    const name = member(node, "name")?.value;
    const kind = member(node, "kind")?.value;
    if (typeof pkg !== "string" || !JAVA_PKG.test(pkg) || typeof name !== "string" || !JAVA_IDENT.test(name) || typeof kind !== "string") {
      report("item", "error", "Invalid Javadoc class entry.", node);
      continue;
    }
    const fqn = `${pkg}.${name}`;
    if (!CLASS_KINDS.has(kind)) {
      report("unsupported", "warning", `Skipped ${kind} ${fqn}: unsupported Javadoc kind.`, node);
      continue;
    }
    addEntry(fqn, `symbol:javadoc:${kind}:${fqn}`, fqn, kind, `${kind} ${fqn}`, `symbol:javadoc:package:${pkg}`, node);
  }

  for (const node of methods) {
    const owner = member(node, "class")?.value;
    const name = member(node, "name")?.value;
    const params = member(node, "parameters")?.items?.map((item) => item.value);
    const signature = member(node, "signature")?.value;
    if (typeof owner !== "string" || !JAVA_PKG.test(owner) || typeof name !== "string" || !JAVA_IDENT.test(name)
      || params === undefined || !params.every((param): param is string => typeof param === "string" && param.trim() !== "")
      || typeof signature !== "string" || signature.trim() === "") {
      report("item", "error", "Invalid Javadoc method entry.", node);
      continue;
    }
    const fqn = `${owner}#${name}(${params.join(",")})`;
    addEntry(fqn, `symbol:javadoc:method:${fqn}`, fqn, "method", signature.trim(), byRef.get(owner), node);
  }

  if (diagnostics.some(({ severity }) => severity === "error")) return { diagnostics };

  const items: JavadocItem[] = rawEntries
    .sort((a, b) => byCodePoint(a.id, b.id))
    .map(({ linkNodes, ...rest }) => ({
      ...rest,
      links: [...linkNodes]
        .sort((a, b) => byCodePoint(a.label, b.label) || byCodePoint(a.target, b.target))
        .map(({ label, target, node }) => {
          const resolved = byRef.get(target);
          if (resolved === undefined) {
            report("link", "warning", `Unresolved Javadoc reference ${JSON.stringify(label)} in ${rest.name}.`, node);
            return { label };
          }
          return { label, target: resolved };
        }),
    }));

  return { snapshot: { spec: spec.value, items }, diagnostics };
}
