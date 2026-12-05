/**
 * Builds the page and navigation entries of one read API reference.
 *
 * Every operation becomes one page at its `url`, titled by its `title`, with plain text that search can index.
 * Pages and navigation entries are sorted by URL and tag, so the order of the operations as they arrive changes
 * nothing. Two operation ids that are equal after case folding would address one folder on a case-insensitive file
 * system, so they are one `api-reference.duplicate-id` error and no page is built.
 */
import type { Diagnostic } from "../contracts/index.ts";
import type { NavGroup, NavItem, NavLink } from "../contracts/nav.ts";
import { createHash } from "node:crypto";
import type { RustdocSnapshot } from "./rustdoc.ts";
import type { JavadocSnapshot } from "./javadoc.ts";
import type { TypeDocSnapshot } from "./typedoc.ts";
import type { AsyncApiDocument, AsyncApiOperation } from "./asyncapi.ts";
import type {
  ApiDocument,
  ApiExample,
  ApiMediaType,
  ApiOperation,
  ApiParameter,
  ApiSchema,
} from "./read.ts";

/** One operation's page, with the text search reads from it. */
export interface ApiReferencePage {
  /** The page URL, including the reference path and any `base` the reader was given. */
  readonly url: string;
  /** The page title: the operation's summary, else its method and path. */
  readonly title: string;
  /** The operation's description, when it has one. */
  readonly description?: string;
  /** The operation the page shows. */
  readonly operation: ApiOperation;
  /** Plain text of the operation: title, method, path, parameters, body, and responses. */
  readonly text: string;
}

/** What {@link buildApiReferencePages} built. */
export interface ApiReferencePages {
  /** One page per operation, sorted by URL. */
  readonly pages: readonly ApiReferencePage[];
  /** The operations grouped by tag, with untagged operations as top-level links. */
  readonly navigation: readonly NavItem[];
  /** Findings that kept pages from being built; empty on success. */
  readonly diagnostics: readonly Diagnostic[];
}

/** Compares by code point, never by locale or UTF-16 unit. */
function byCodePoint(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) {
    const difference = left[index]!.codePointAt(0)! - right[index]!.codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

/** The examples as searchable text: their names, summaries, and values. */
function exampleText(examples: readonly ApiExample[]): readonly string[] {
  const out: string[] = [];
  for (const example of examples) {
    out.push(example.name);
    if (example.summary !== undefined) out.push(example.summary);
    out.push(JSON.stringify(example.value));
  }
  return out;
}

/** The schema's keywords and property names as searchable text. */
function schemaText(schema: ApiSchema): readonly string[] {
  const out: string[] = [];
  if (schema.type !== undefined) out.push(...(Array.isArray(schema.type) ? schema.type : [schema.type]));
  if (schema.format !== undefined) out.push(schema.format);
  if (schema.description !== undefined) out.push(schema.description);
  if (schema.enum !== undefined) out.push(...schema.enum.map((value) => JSON.stringify(value)));
  if (schema.default !== undefined) out.push(JSON.stringify(schema.default));
  out.push(...schema.required);
  for (const property of schema.properties) {
    out.push(property.name, ...schemaText(property.schema));
  }
  if (schema.items !== undefined) out.push(...schemaText(schema.items));
  if (typeof schema.additionalProperties === "object") out.push(...schemaText(schema.additionalProperties));
  return out;
}

/** One media type as searchable text: its type, schema, and examples. */
function mediaText(media: ApiMediaType): readonly string[] {
  return [media.type, ...(media.schema === undefined ? [] : schemaText(media.schema)), ...exampleText(media.examples)];
}

/** One parameter as searchable text. */
function parameterText(parameter: ApiParameter): readonly string[] {
  return [
    parameter.name,
    parameter.in,
    ...(parameter.description === undefined ? [] : [parameter.description]),
    ...schemaText(parameter.schema),
    ...exampleText(parameter.examples),
  ];
}

/** The operation's title, method, path, description, tags, parameters, body, and responses as plain text. */
function textOf(operation: ApiOperation): string {
  const lines = [operation.title, `${operation.method.toUpperCase()} ${operation.path}`];
  if (operation.description !== undefined) lines.push(operation.description);
  lines.push(...operation.tags);
  for (const parameter of operation.parameters) lines.push(...parameterText(parameter));
  if (operation.requestBody !== undefined) {
    lines.push("Request body");
    if (operation.requestBody.description !== undefined) lines.push(operation.requestBody.description);
    for (const media of operation.requestBody.content) lines.push(...mediaText(media));
  }
  for (const response of operation.responses) {
    lines.push(response.status, response.description);
    for (const media of response.content) lines.push(...mediaText(media));
  }
  return lines.filter((line) => line !== "").join("\n");
}

/** The navigation entries: one group per tag, then one link for each untagged operation. */
function navigationOf(entries: readonly { readonly title: string; readonly url: string; readonly tags: readonly string[] }[]): readonly NavItem[] {
  const groups = new Map<string, NavLink[]>();
  const untagged: NavLink[] = [];
  for (const entry of entries) {
    const link: NavLink = { title: entry.title, url: entry.url };
    if (entry.tags.length === 0) untagged.push(link);
    for (const tag of new Set(entry.tags)) {
      const children = groups.get(tag);
      if (children === undefined) groups.set(tag, [link]);
      else children.push(link);
    }
  }
  const navigation: NavItem[] = [...groups.entries()]
    .sort(([a], [b]) => byCodePoint(a, b))
    .map(([title, children]): NavGroup => ({ title, children }));
  navigation.push(...untagged);
  return navigation;
}

/**
 * Builds one page and one navigation entry for every operation of `document`. A duplicate id, compared after case
 * folding, is an error and builds no page at all.
 */
export function buildApiReferencePages(document: ApiDocument): ApiReferencePages {
  const operations = [...document.operations].sort((a, b) => byCodePoint(a.url, b.url));
  const diagnostics: Diagnostic[] = [];
  const ids = new Map<string, string>();
  for (const operation of operations) {
    const folded = operation.id.toLowerCase();
    const previous = ids.get(folded);
    if (previous !== undefined) {
      diagnostics.push({
        id: "api-reference.duplicate-id",
        severity: "error",
        message: `Operation id "${operation.id}" duplicates "${previous}" after case folding.`,
      });
      return { pages: [], navigation: [], diagnostics };
    }
    ids.set(folded, operation.id);
  }
  const pages: ApiReferencePage[] = operations.map((operation) => ({
    url: operation.url,
    title: operation.title,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    operation,
    text: textOf(operation),
  }));
  return { pages, navigation: navigationOf(pages.map((page) => ({ title: page.title, url: page.url, tags: page.operation.tags }))), diagnostics };
}

/** One AsyncAPI operation's page, with searchable text covering servers, channels, messages, and payload schemas. */
export interface AsyncApiReferencePage {
  readonly url: string;
  readonly title: string;
  readonly description?: string;
  readonly operation: AsyncApiOperation;
  readonly text: string;
}

/** What {@link buildAsyncApiReferencePages} built. */
export interface AsyncApiReferencePages {
  readonly pages: readonly AsyncApiReferencePage[];
  readonly navigation: readonly NavItem[];
  readonly diagnostics: readonly Diagnostic[];
}

function asyncApiTextOf(operation: AsyncApiOperation): string {
  const lines = [operation.title, `${operation.action.toUpperCase()} ${operation.address}`];
  if (operation.summary !== undefined) lines.push(operation.summary);
  if (operation.description !== undefined) lines.push(operation.description);
  lines.push(...operation.tags);
  for (const server of operation.servers) {
    lines.push(`${server.name} ${server.protocol} ${server.url}`);
    if (server.description !== undefined) lines.push(server.description);
  }
  for (const message of operation.messages) {
    lines.push(message.name);
    if (message.title !== undefined) lines.push(message.title);
    if (message.description !== undefined) lines.push(message.description);
    if (message.contentType !== undefined) lines.push(message.contentType);
    if (message.headers !== undefined) lines.push(...schemaText(message.headers));
    if (message.payload !== undefined) lines.push(...schemaText(message.payload));
  }
  return lines.filter((line) => line !== "").join("\n");
}

/** Builds one page and one navigation entry for every operation in an AsyncAPI document. */
export function buildAsyncApiReferencePages(document: AsyncApiDocument): AsyncApiReferencePages {
  const operations = [...document.operations].sort((a, b) => byCodePoint(a.url, b.url));
  const diagnostics: Diagnostic[] = [];
  const ids = new Map<string, string>();
  for (const operation of operations) {
    const folded = operation.id.toLowerCase();
    const previous = ids.get(folded);
    if (previous !== undefined) {
      diagnostics.push({
        id: "asyncapi.duplicate-id",
        severity: "error",
        message: `Operation id "${operation.id}" duplicates "${previous}" after case folding.`,
        pos: operation.source,
      });
      return { pages: [], navigation: [], diagnostics };
    }
    ids.set(folded, operation.id);
  }
  const pages: AsyncApiReferencePage[] = operations.map((operation) => ({
    url: operation.url,
    title: operation.title,
    ...(operation.description === undefined ? {} : { description: operation.description }),
    operation,
    text: asyncApiTextOf(operation),
  }));
  return { pages, navigation: navigationOf(pages.map((page) => ({ title: page.title, url: page.url, tags: page.operation.tags }))), diagnostics };
}

function hashRoute(prefix: string, id: string): string {
  return `${prefix}${createHash("sha256").update(id).digest("hex")}/`;
}

/** Routes depend on canonical identity, including Rust's case-sensitive spelling. */
export function rustdocPages(current: RustdocSnapshot, baseline: RustdocSnapshot | undefined, prefix: string) {
  const urlOf = (id: string): string => hashRoute(prefix, id);
  const ids = new Set(current.items.map(({ id }) => id));
  const removed = (baseline?.items ?? []).filter(({ id }) => !ids.has(id));
  return [...current.items, ...removed].sort((a, b) => byCodePoint(a.id, b.id)).map((item) => {
    const isRemoved = !ids.has(item.id);
    return {
      ...item,
      url: urlOf(item.id),
      removed: isRemoved,
      links: isRemoved ? [] : item.links.map(({ label, target }) => ({ label, url: target === undefined ? undefined : urlOf(target) })),
    };
  });
}

/** Routes depend on canonical Javadoc identity, preserving overload parameter lists. */
export function javadocPages(snapshot: JavadocSnapshot, prefix: string) {
  const urlOf = (id: string): string => hashRoute(prefix, id);
  return [...snapshot.items].sort((a, b) => byCodePoint(a.id, b.id)).map((item) => ({
    ...item,
    url: urlOf(item.id),
    links: item.links.map(({ label, target }) => ({ label, url: target === undefined ? undefined : urlOf(target) })),
  }));
}

/** Routes depend on canonical TypeDoc identity, preserving signature overloads and removed baseline URLs. */
export function typedocPages(current: TypeDocSnapshot, baseline: TypeDocSnapshot | undefined, prefix: string) {
  const urlOf = (id: string): string => hashRoute(prefix, id);
  const ids = new Set(current.items.map(({ id }) => id));
  const removed = (baseline?.items ?? []).filter(({ id }) => !ids.has(id));
  return [...current.items, ...removed].sort((a, b) => byCodePoint(a.id, b.id)).map((item) => {
    const isRemoved = !ids.has(item.id);
    return {
      ...item,
      url: urlOf(item.id),
      removed: isRemoved,
      links: isRemoved ? [] : item.links.map(({ label, target }) => ({ label, url: target === undefined ? undefined : urlOf(target) })),
    };
  });
}
