/**
 * Builds the pages of one pinned OpenAPI reference: the index at `<path>` and one page per operation. The pages are
 * ordinary doc pages, so search, the sitemap, and the Markdown twin see them; the theme renders the operation from the
 * `apiReference` front matter.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Diagnostic, NavItem, Page, SiteConfig, SourcePos } from "../contracts/index.ts";
import { buildApiReferencePages, buildAsyncApiReferencePages, javadocPages, rustdocPages, typedocPages, type ApiReferencePage } from "../api-reference/pages.ts";
import { buildPlaygroundManifest } from "../api-reference/playground.ts";
import { readApiReference, readAsyncApiReference } from "../api-reference/read.ts";
import { readJavadoc } from "../api-reference/javadoc.ts";
import { readRustdoc, sameRustdocLock } from "../api-reference/rustdoc.ts";
import { readTypeDoc } from "../api-reference/typedoc.ts";
import { DEFAULT_TOC } from "../model/toc.ts";

/** What the build gets from one reference. */
export interface BuiltApiReference {
  readonly pages: readonly Page[];
  /** The reference's title, used for the navigation group. */
  readonly title: string;
  /** The operations grouped by tag, in navigation order. */
  readonly navigation: readonly NavItem[];
  readonly diagnostics: readonly Diagnostic[];
}

/** A position at the top of the reference's source file. */
function sourceOf(file: string): SourcePos {
  return { file, line: 1, column: 1, endLine: 1, endColumn: 1 };
}

/** Escapes the text the theme may not render, so a search index and a Markdown twin stay readable. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (char) => (char === "&" ? "&amp;" : char === "<" ? "&lt;" : "&gt;"));
}

function htmlLink(label: string, url: string): string {
  return `<a href="${escapeHtml(url).replaceAll('"', "&quot;")}">${escapeHtml(label)}</a>`;
}

async function buildRustdoc(root: string, config: SiteConfig): Promise<BuiltApiReference> {
  const reference = config.apiReference!;
  const [current, baseline] = await Promise.all([
    readRustdoc(root, reference.source),
    reference.baseline === undefined ? undefined : readRustdoc(root, reference.baseline),
  ]);
  const diagnostics = [...current.diagnostics, ...(baseline?.diagnostics ?? [])];
  const snapshot = current.snapshot;
  const previous = baseline?.snapshot;
  if (snapshot === undefined || (baseline !== undefined && previous === undefined)) {
    return { title: "Rust reference", pages: [], navigation: [], diagnostics };
  }
  if (previous !== undefined && !sameRustdocLock(snapshot.lock, previous.lock)) {
    diagnostics.push({ id: "rustdoc.baseline", severity: "error", message: "The rustdoc baseline must have the same crate, target and enabled features.", pos: sourceOf(reference.baseline!) });
    return { title: "Rust reference", pages: [], navigation: [], diagnostics };
  }

  const prefix = `${config.base}${reference.path ?? "/reference/"}`;
  const entries = rustdocPages(snapshot, previous, prefix);
  const title = `${snapshot.lock.crate} Rust reference`;
  const features = `Enabled features: ${snapshot.lock.features.join(", ") || "none"}`;
  const navigation: NavItem[] = entries.map((entry) => ({ title: entry.removed ? `${entry.name} (removed)` : entry.name, url: entry.url }));
  const page = (url: string, heading: string, source: SourcePos, html: string, markdown: string): Page => ({
    url, title: heading, source, html, markdown, frontMatter: { title: heading },
    lang: config.lang, dir: config.dir, headings: [], toc: DEFAULT_TOC, kind: "doc",
  });
  const index = page(prefix, title, sourceOf(reference.source),
    `<p>${escapeHtml(features)}</p><ul>${entries.map((entry) => `<li>${htmlLink(entry.name, entry.url)}${entry.removed ? " (removed)" : ""}</li>`).join("")}</ul>`,
    `${features}\n\n${entries.map((entry) => `- [${entry.name}](${entry.url})${entry.removed ? " (removed)" : ""}`).join("\n")}\n`);
  const pages = entries.map((entry) => {
    const summary = entry.removed ? `Removed from the current snapshot: ${entry.name}` : `${entry.kind} ${entry.name}`;
    const docs = entry.removed ? "" : entry.docs;
    const links = entry.links.map(({ label, url }) => url === undefined ? `${escapeHtml(label)} (unresolved)` : htmlLink(label, url));
    const html = `<p>${escapeHtml(summary)}</p>${docs === "" ? "" : `<pre>${escapeHtml(docs)}</pre>`}${links.length === 0 ? "" : `<p>References</p><ul>${links.map((link) => `<li>${link}</li>`).join("")}</ul>`}`;
    const markdown = [summary, docs, ...entry.links.map(({ label, url }) => url === undefined ? `${label} (unresolved)` : `[${label}](${url})`)].filter(Boolean).join("\n\n");
    return page(entry.url, entry.name, entry.source, html, markdown);
  });
  return { title, pages: [index, ...pages], navigation, diagnostics };
}

async function buildJavadoc(root: string, config: SiteConfig): Promise<BuiltApiReference> {
  const reference = config.apiReference!;
  const { snapshot, diagnostics } = await readJavadoc(root, reference.source);
  if (snapshot === undefined) {
    return { title: "Javadoc reference", pages: [], navigation: [], diagnostics };
  }
  const prefix = `${config.base}${reference.path ?? "/reference/"}`;
  const entries = javadocPages(snapshot, prefix);
  const title = `Javadoc ${snapshot.spec} reference`;
  const navigation: NavItem[] = entries.map((entry) => ({ title: entry.name, url: entry.url }));
  const page = (url: string, heading: string, source: SourcePos, html: string, markdown: string): Page => ({
    url, title: heading, source, html, markdown, frontMatter: { title: heading },
    lang: config.lang, dir: config.dir, headings: [], toc: DEFAULT_TOC, kind: "doc",
  });
  const index = page(
    prefix,
    title,
    sourceOf(reference.source),
    `<p>${escapeHtml(`Javadoc spec ${snapshot.spec}`)}</p><ul>${entries.map((entry) => `<li>${htmlLink(entry.name, entry.url)}</li>`).join("")}</ul>`,
    `Javadoc spec ${snapshot.spec}\n\n${entries.map((entry) => `- [${entry.name}](${entry.url})`).join("\n")}\n`,
  );
  const pages = entries.map((entry) => {
    const tagsHtml = entry.tags.length === 0
      ? ""
      : `<ul>${entry.tags.map((tag) => `<li>@${escapeHtml(tag.tag)}${tag.name === undefined ? "" : ` ${escapeHtml(tag.name)}`}: ${escapeHtml(tag.text)}</li>`).join("")}</ul>`;
    const linksHtml = entry.links.length === 0
      ? ""
      : `<p>References</p><ul>${entry.links.map(({ label, url }) => `<li>${url === undefined ? `${escapeHtml(label)} (unresolved)` : htmlLink(label, url)}</li>`).join("")}</ul>`;
    const html = `<p>${escapeHtml(entry.signature)}</p>${entry.docs === "" ? "" : `<pre>${escapeHtml(entry.docs)}</pre>`}${tagsHtml}${linksHtml}`;
    const markdown = [
      entry.signature,
      entry.docs,
      ...entry.tags.map((tag) => `@${tag.tag}${tag.name === undefined ? "" : ` ${tag.name}`}: ${tag.text}`),
      ...entry.links.map(({ label, url }) => (url === undefined ? `${label} (unresolved)` : `[${label}](${url})`)),
    ].filter(Boolean).join("\n\n");
    return page(entry.url, entry.name, entry.source, html, markdown);
  });
  return { title, pages: [index, ...pages], navigation, diagnostics };
}

async function buildTypeDoc(root: string, config: SiteConfig): Promise<BuiltApiReference> {
  const reference = config.apiReference!;
  const [current, baseline] = await Promise.all([
    readTypeDoc(root, reference.source),
    reference.baseline === undefined ? undefined : readTypeDoc(root, reference.baseline),
  ]);
  const diagnostics = [...current.diagnostics, ...(baseline?.diagnostics ?? [])];
  const snapshot = current.snapshot;
  const previous = baseline?.snapshot;
  if (snapshot === undefined || (baseline !== undefined && previous === undefined)) {
    return { title: "TypeDoc reference", pages: [], navigation: [], diagnostics };
  }
  const prefix = `${config.base}${reference.path ?? "/reference/"}`;
  const entries = typedocPages(snapshot, previous, prefix);
  const title = `${snapshot.project} TypeDoc reference`;
  const navigation: NavItem[] = entries.map((entry) => ({ title: entry.removed ? `${entry.name} (removed)` : entry.name, url: entry.url }));
  const page = (url: string, heading: string, source: SourcePos, html: string, markdown: string): Page => ({
    url, title: heading, source, html, markdown, frontMatter: { title: heading },
    lang: config.lang, dir: config.dir, headings: [], toc: DEFAULT_TOC, kind: "doc",
  });
  const index = page(
    prefix,
    title,
    sourceOf(reference.source),
    `<p>${escapeHtml(`TypeDoc schema ${snapshot.schemaVersion}`)}</p><ul>${entries.map((entry) => `<li>${htmlLink(entry.name, entry.url)}${entry.removed ? " (removed)" : ""}</li>`).join("")}</ul>`,
    `TypeDoc schema ${snapshot.schemaVersion}\n\n${entries.map((entry) => `- [${entry.name}](${entry.url})${entry.removed ? " (removed)" : ""}`).join("\n")}\n`,
  );
  const pages = entries.map((entry) => {
    const summary = entry.removed ? `Removed from the current snapshot: ${entry.signature}` : entry.signature;
    const docs = entry.removed ? "" : entry.docs;
    const sourcesHtml = entry.sources.length === 0
      ? ""
      : `<p>Source</p><ul>${entry.sources.map((src) => {
          const loc = `${src.fileName}:${src.line}${src.character === undefined ? "" : `:${src.character}`}`;
          return `<li>${src.url === undefined ? escapeHtml(loc) : htmlLink(loc, src.url)}</li>`;
        }).join("")}</ul>`;
    const linksHtml = entry.links.length === 0
      ? ""
      : `<p>References</p><ul>${entry.links.map(({ label, url }) => `<li>${url === undefined ? `${escapeHtml(label)} (unresolved)` : htmlLink(label, url)}</li>`).join("")}</ul>`;
    const html = `<p>${escapeHtml(summary)}</p>${docs === "" ? "" : `<pre>${escapeHtml(docs)}</pre>`}${sourcesHtml}${linksHtml}`;
    const markdown = [
      summary,
      docs,
      ...entry.sources.map((src) => {
        const loc = `${src.fileName}:${src.line}${src.character === undefined ? "" : `:${src.character}`}`;
        return src.url === undefined ? loc : `[${loc}](${src.url})`;
      }),
      ...entry.links.map(({ label, url }) => (url === undefined ? `${label} (unresolved)` : `[${label}](${url})`)),
    ].filter(Boolean).join("\n\n");
    return page(entry.url, entry.name, entry.source, html, markdown);
  });
  return { title, pages: [index, ...pages], navigation, diagnostics };
}

/** A one-line description for the head: the first paragraph with its whitespace collapsed, at most 200 characters. */
function summaryOf(text: string): string {
  const flat = (text.trim().split(/\n\s*\n/)[0] ?? "").replace(/\s+/g, " ").trim();
  return flat.length <= 200 ? flat : `${flat.slice(0, 199).trimEnd()}…`;
}

/** One operation as a doc page; the theme reads the operation model from the front matter. */
function operationPage(page: ApiReferencePage, config: SiteConfig, file: string): Page {
  return {
    url: page.url,
    source: sourceOf(file),
    frontMatter: {
      title: page.title,
      description: summaryOf(page.description ?? "") || `${page.operation.method.toUpperCase()} ${page.operation.path}`,
      layout: "api-reference",
      apiReference: { kind: "operation", operation: page.operation, playground: buildPlaygroundManifest(page.operation) },
    },
    title: page.title,
    lang: config.lang,
    dir: config.dir,
    headings: [],
    toc: DEFAULT_TOC,
    html: `<pre class="api-reference">${escapeHtml(page.text)}</pre>`,
    markdown: page.text,
    kind: "doc",
  };
}

async function buildAsyncApi(root: string, config: SiteConfig): Promise<BuiltApiReference> {
  const reference = config.apiReference!;
  const file = reference.source;
  const path = reference.path ?? "/reference/";
  let text: string;
  try {
    text = await readFile(resolve(root, file), "utf8");
  } catch (err) {
    return {
      pages: [],
      title: "AsyncAPI reference",
      navigation: [],
      diagnostics: [{
        id: "asyncapi.input",
        severity: "error",
        message: `The AsyncAPI source "${file}" cannot be read: ${err instanceof Error ? err.message : String(err)}.`,
        pos: sourceOf(file),
        help: "Point `apiReference.source` at an AsyncAPI file in the site.",
      }],
    };
  }
  const read = readAsyncApiReference(text, file, `${config.base}${path}`);
  if (read.document === undefined) {
    return { pages: [], title: "AsyncAPI reference", navigation: [], diagnostics: [...read.diagnostics] };
  }
  const document = read.document;
  const built = buildAsyncApiReferencePages(document);
  const index: Page = {
    url: `${config.base}${path}`,
    source: sourceOf(file),
    frontMatter: {
      title: document.title,
      description: summaryOf(document.description ?? "") || `${document.title} AsyncAPI reference, version ${document.version}, with ${built.pages.length} operations.`,
      apiReference: {
        kind: "asyncapi-index",
        title: document.title,
        version: document.version,
        asyncapi: document.asyncapi,
        ...(document.description === undefined ? {} : { description: document.description }),
        servers: document.servers,
        channels: document.channels,
        messages: document.messages,
        navigation: built.navigation,
      },
    },
    title: document.title,
    lang: config.lang,
    dir: config.dir,
    headings: [],
    toc: DEFAULT_TOC,
    html: `<pre class="api-reference">${escapeHtml(built.pages.map((page) => page.title).join("\n"))}</pre>`,
    markdown: built.pages.map((page) => `# ${page.title}`).join("\n\n"),
    kind: "doc",
  };
  const pages: Page[] = built.pages.map((page) => ({
    url: page.url,
    source: page.operation.source,
    frontMatter: {
      title: page.title,
      description: summaryOf(page.description ?? page.operation.summary ?? "") || `${page.operation.action.toUpperCase()} ${page.operation.address}`,
      apiReference: { kind: "asyncapi-operation", operation: page.operation },
    },
    title: page.title,
    lang: config.lang,
    dir: config.dir,
    headings: [],
    toc: DEFAULT_TOC,
    html: `<pre class="api-reference">${escapeHtml(page.text)}</pre>`,
    markdown: page.text,
    kind: "doc",
  }));
  return {
    pages: [index, ...pages],
    title: document.title,
    navigation: built.navigation,
    diagnostics: [...read.diagnostics, ...built.diagnostics],
  };
}

/**
 * Reads the reference named by `config.apiReference` and returns its pages. A missing or invalid document yields the
 * diagnostics and no pages, so a build never writes half a reference.
 */
export async function buildApiReferencePagesFor(root: string, config: SiteConfig): Promise<BuiltApiReference> {
  const reference = config.apiReference;
  if (reference === undefined) return { pages: [], title: "API reference", navigation: [], diagnostics: [] };
  if (reference.format === "rustdoc") return buildRustdoc(root, config);
  if (reference.format === "javadoc") return buildJavadoc(root, config);
  if (reference.format === "asyncapi") return buildAsyncApi(root, config);
  if (reference.format === "typedoc") return buildTypeDoc(root, config);
  const file = reference.source;
  const path = reference.path ?? "/reference/";
  let text: string;
  try {
    text = await readFile(resolve(root, file), "utf8");
  } catch (err) {
    return {
      pages: [],
      title: "API reference",
      navigation: [],
      diagnostics: [
        {
          id: "api-reference.input",
          severity: "error",
          message: `The API reference source "${file}" cannot be read: ${err instanceof Error ? err.message : String(err)}.`,
          pos: sourceOf(file),
          help: "Point `apiReference.source` at an OpenAPI file in the site.",
        },
      ],
    };
  }

  const read = readApiReference(text, file, `${config.base}${path}`);
  if (read.document === undefined) {
    return { pages: [], title: "API reference", navigation: [], diagnostics: [...read.diagnostics] };
  }
  const document = read.document;
  const built = buildApiReferencePages(document);
  const index: Page = {
    url: `${config.base}${path}`,
    source: sourceOf(file),
    frontMatter: {
      title: document.title,
      description:
        summaryOf(document.description ?? "") || `${document.title} API reference, version ${document.version}, with ${built.pages.length} operations.`,
      layout: "api-reference-index",
      apiReference: {
        kind: "index",
        title: document.title,
        version: document.version,
        ...(document.description === undefined ? {} : { description: document.description }),
        navigation: built.navigation,
      },
    },
    title: document.title,
    lang: config.lang,
    dir: config.dir,
    headings: [],
    toc: DEFAULT_TOC,
    html: `<pre class="api-reference">${escapeHtml(built.pages.map((page) => page.title).join("\n"))}</pre>`,
    markdown: built.pages.map((page) => `# ${page.title}`).join("\n\n"),
    kind: "doc",
  };
  return {
    pages: [index, ...built.pages.map((page) => operationPage(page, config, file))],
    title: document.title,
    navigation: built.navigation,
    diagnostics: [...read.diagnostics, ...built.diagnostics],
  };
}
