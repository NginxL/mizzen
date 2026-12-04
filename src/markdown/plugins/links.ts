import type { Link, LinkReference, Nodes, Root } from "mdast";
import { posix } from "node:path";
import { permalink } from "../../content/permalink.ts";
import { urlOfRecord } from "../../data/record-context.ts";
import type { Plugin } from "unified";

/**
 * Rewrites links to source `.md` files into their page URLs, and marks external links with
 * `rel="external"` on the rendered `<a>`.
 *
 * Authors link to source files (`../install.md#step-2`); readers get the page URL. A link resolves
 * relative to the page's own source directory and keeps its anchor, so `./index.md`,
 * `guide/README.md`, and `../commands.md#run` turn into `/reference/`, `/guide/`, and
 * `/commands/#run` through the pretty-URL rules ({@link permalink}).
 *
 * External links (a scheme such as `https:` or `mailto:`, or protocol-relative `//`) keep their URL
 * and gain `rel="external"`; the attribute lands in the node's `data.hProperties`, where
 * HTML generation reads it. Same-page anchors (`#intro`) stay put, and a site-absolute `.md` link
 * (`/install.md`) names its source path from the site root.
 *
 * The processor is shared and `parseMarkdown` receives no page context, so the pipeline announces
 * each page with {@link setLinksPagePath} before parsing and clears it after. Without a page path,
 * `.md` links stay unchanged rather than guessed.
 */

/** Source-path extension that marks a link as pointing at a page's source file. */
const PAGE_LINK = /\.(?:md|mdx|markdown)$/i;

/** A scheme (`https:`, `mailto:`) or protocol-relative (`//`) URL, which leaves the site. */
const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

/** The source path (`a/b.md`) of the page being parsed, for the duration of one parse. */
let pagePath: string | undefined;

/** Announce the page being parsed, so relative `.md` links resolve against its directory. */
export function setLinksPagePath(path: string | undefined): void {
  pagePath = path;
}

function visit(node: Nodes, visitFn: (n: Nodes) => void): void {
  visitFn(node);
  if ("children" in node) {
    for (const child of node.children) visit(child, visitFn);
  }
}

/** Splits a URL into its path and its `#anchor` ("" when there is none). */
function splitAnchor(url: string): { path: string; anchor: string } {
  const at = url.indexOf("#");
  return at === -1 ? { path: url, anchor: "" } : { path: url.slice(0, at), anchor: url.slice(at) };
}

/** The page URL for a relative `.md` link, or `undefined` when the plugin leaves it alone. */
function pageUrlOf(url: string, sourcePath: string | undefined): string | undefined {
  if (sourcePath === undefined) return undefined;
  if (EXTERNAL.test(url)) return undefined;
  const { path, anchor } = splitAnchor(url);
  if (!PAGE_LINK.test(path)) return undefined;
  // A site-absolute link (`/install.md`) already names its source path from the root; a relative
  // one (`../install.md`) resolves against the page's own directory.
  const source = path.startsWith("/")
    ? path.slice(1)
    : posix.normalize(posix.join(posix.dirname(sourcePath.replace(/\\/g, "/")), path));
  return permalink(source) + anchor;
}

/** Adds `rel="external"` to a link node's HTML attributes, keeping any `rel` already set. */
function markExternal(node: Link | LinkReference): void {
  const data = (node.data ??= {}) as Record<string, unknown>;
  const props = data.hProperties;
  if (props !== null && typeof props === "object" && !Array.isArray(props)) {
    const record = props as Record<string, unknown>;
    const rel = record.rel;
    if (typeof rel === "string" && rel !== "") {
      if (!/\bexternal\b/.test(rel)) record.rel = `${rel} external`;
    } else if (rel === undefined || rel === null || rel === "") {
      record.rel = "external";
    }
  } else {
    data.hProperties = { rel: "external" };
  }
}

export const name = "links";
export const order = 10;

/** What {@link applyRecordLinks} knows about the site. */
export interface RecordLinkContext {
  /** Collections by name, so an address names a real record. */
  readonly collections: Parameters<typeof urlOfRecord>[0];
  /** The collections' config, for the URL pattern. */
  readonly config: Parameters<typeof urlOfRecord>[1];
  /** Site `base`. */
  readonly base: string;
  /** The page language's URL prefix. */
  readonly prefix: string;
  /** The page's language, so the target's pattern fills from localized fields. */
  readonly lang: string;
  /** The site's default language, the fallback for a missing translation. */
  readonly defaultLang: string;
  /** The file the link is written in, for diagnostics. */
  readonly file: string;
}

/** Removes `external` from a link's `rel`, keeping any other relationship it had. */
function internal(node: { readonly data?: unknown }): void {
  const data = node.data as { hProperties?: Record<string, unknown> } | undefined;
  const props = data?.hProperties;
  if (props === undefined) return;
  const rel = props["rel"];
  if (typeof rel !== "string") return;
  const kept = rel.split(/\s+/).filter((token) => token !== "" && token !== "external");
  if (kept.length === 0) delete props["rel"];
  else props["rel"] = kept.join(" ");
}

/** A `record:<collection>/<id>` address, split into its two parts. */
function recordAddress(url: string): { readonly collection: string; readonly id: string } | undefined {
  if (!url.startsWith("record:")) return undefined;
  const address = url.slice("record:".length);
  const at = address.indexOf("/");
  if (at <= 0 || at === address.length - 1) return undefined;
  return { collection: address.slice(0, at), id: address.slice(at + 1) };
}

/**
 * Rewrites `record:<collection>/<id>` links to the record page's URL, in links and in reference definitions. The
 * address names no page when the collection or the record is missing; it is left as written so the link check reports
 * it at the same position.
 */
export function applyRecordLinks(tree: Root, ctx: RecordLinkContext): void {
  const recordDefinitions = new Set<string>();
  visit(tree, (node) => {
    if (node.type !== "definition") return;
    const address = recordAddress(node.url);
    if (address === undefined) return;
    recordDefinitions.add(node.identifier);
    const url = urlOfRecord(
      ctx.collections,
      ctx.config,
      ctx.base,
      ctx.prefix,
      address.collection,
      address.id,
      ctx.lang,
      ctx.defaultLang,
    );
    // An address with no page becomes an empty link in the HTML; the original address stays in the page's Markdown,
    // where the link check reports it at its position.
    node.url = url ?? "";
  });
  visit(tree, (node) => {
    if (node.type === "linkReference") {
      if (recordDefinitions.has(node.identifier)) internal(node);
      return;
    }
    if (node.type !== "link") return;
    const address = recordAddress(node.url);
    if (address === undefined) return;
    const url = urlOfRecord(
      ctx.collections,
      ctx.config,
      ctx.base,
      ctx.prefix,
      address.collection,
      address.id,
      ctx.lang,
      ctx.defaultLang,
    );
    // The address no longer leaves the site, so the external marker the links plugin added must go.
    internal(node);
    node.url = url ?? "";
  });
}

export function applyPageLinks(tree: Root, sourcePath: string | undefined): void {
  // Reference-style links resolve through their definitions at HTML time, so definitions are
  // rewritten first and the references read the rewritten target to decide `rel`.
  const targets = new Map<string, string>();
  visit(tree, (node) => {
    if (node.type !== "definition") return;
    const pageUrl = pageUrlOf(node.url, sourcePath);
    if (pageUrl !== undefined) node.url = pageUrl;
    targets.set(node.identifier, node.url);
  });
  visit(tree, (node) => {
    if (node.type === "link") {
      const pageUrl = pageUrlOf(node.url, sourcePath);
      if (pageUrl !== undefined) node.url = pageUrl;
      else if (EXTERNAL.test(node.url)) markExternal(node);
      return;
    }
    if (node.type === "linkReference") {
      const target = targets.get(node.identifier);
      if (target !== undefined && EXTERNAL.test(target)) markExternal(node);
    }
  });
}

export const plugin: Plugin<[], Root> = () => (tree) => applyPageLinks(tree, pagePath);
