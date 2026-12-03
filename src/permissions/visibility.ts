/**
 * Content visibility: one rule per page, collection, and block, resolved from the page, then its collection, then the
 * site, and finally `public`. A build is restricted to a set of audiences; the public default has none, so private and
 * audience-specific content never reaches it. Nothing here authenticates anyone: a host supplies verified audiences.
 */
import { createHash } from "node:crypto";
import type { Parent, Root } from "mdast";
import type {
  AccessManifest,
  AccessManifestResource,
  Page,
  Site,
  SiteAccess,
  SiteConfig,
  VisibilityValue,
} from "../contracts/index.ts";
import type { NavGroup, NavItem, NavTree } from "../contracts/nav.ts";

/** A normalized visibility rule, or the reason the written value was refused. */
export interface ParsedVisibility {
  readonly visibility?: VisibilityValue;
  readonly problem?: string;
}

/** Upper-case and surrounding whitespace are noise in an audience name, not a different audience. */
function cleanAudience(name: string): string {
  return name.trim();
}

/**
 * Reads a visibility value: `public`, `private`, or a non-empty list of audience names. Anything else is refused, and
 * the caller must treat the resource as private rather than inventing `public`.
 */
export function normalizeVisibility(value: unknown): ParsedVisibility {
  if (value === undefined || value === null) return {};
  if (value === "public" || value === "private") return { visibility: value };
  if (!Array.isArray(value)) {
    return { problem: "Visibility must be `public`, `private`, or a list of audience names." };
  }
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || cleanAudience(entry) === "") {
      return { problem: "Every audience in a visibility list must be a non-empty name." };
    }
    if (!names.includes(cleanAudience(entry))) names.push(cleanAudience(entry));
  }
  if (names.length === 0) return { visibility: "private" };
  return { visibility: names };
}

/** The rule a resource inherits when it names none. */
export function resolveVisibility(
  own: VisibilityValue | undefined,
  collection: VisibilityValue | undefined,
  site: VisibilityValue | undefined,
): VisibilityValue {
  return own ?? collection ?? site ?? "public";
}

/** True when a rule lets the public read the resource. */
export function isPublicVisibility(visibility: VisibilityValue | undefined): boolean {
  return visibility === undefined || visibility === "public";
}

/** Audiences a reader must hold; empty for public and for a rule nobody satisfies. */
export function audiencesOf(visibility: VisibilityValue | undefined): readonly string[] {
  if (visibility === undefined || visibility === "public" || visibility === "private") return [];
  return visibility;
}

/** True when every audience the rule requires is in `reader`. The public reader has none, so only `public` passes. */
export function visibleTo(visibility: VisibilityValue | undefined, reader: readonly string[]): boolean {
  if (visibility === undefined || visibility === "public") return true;
  if (visibility === "private") return false;
  return visibility.length > 0 && visibility.every((audience: string) => reader.includes(audience));
}

/** The audience names a `:::audience` block names, or an empty list for a block nobody should read. */
function blockAudiences(attributes: Readonly<Record<string, string | null>> | undefined): string[] {
  const value = attributes?.name ?? attributes?.audience;
  if (value === undefined || value === null) return [];
  return value
    .split(/[,\s]+/)
    .map(cleanAudience)
    .filter((name) => name !== "");
}

/** The directive name a block carries, lower-cased. */
function directiveName(node: { readonly name?: unknown }): string {
  return typeof node.name === "string" ? node.name.toLowerCase() : "";
}

/**
 * Removes blocks the reader may not see and unwraps the audience blocks it may. `:::private` is removed for everyone;
 * `:::audience{name="internal finance"}` stays only when the reader holds every named audience. A block inherits its
 * page's rule first: a page the reader cannot see is filtered before this runs, so a block can narrow a page but never
 * widen it.
 */
export function stripVisibilityBlocks(tree: Root, reader: readonly string[]): boolean {
  let found = false;
  const visit = (parent: Parent): void => {
    const kept: Parent["children"] = [];
    for (const child of parent.children) {
      const candidate = child as { type?: unknown; name?: unknown; attributes?: Readonly<Record<string, string | null>> };
      if (candidate.type === "containerDirective") {
        const name = directiveName(candidate);
        if (name === "private") {
          found = true;
          continue;
        }
        if (name === "audience") {
          found = true;
          const allowed = blockAudiences(candidate.attributes);
          if (allowed.length === 0 || !allowed.every((audience) => reader.includes(audience))) continue;
          const inner = child as Parent;
          visit(inner);
          kept.push(...inner.children);
          continue;
        }
      }
      if ("children" in child) visit(child as Parent);
      kept.push(child);
    }
    parent.children = kept;
  };
  visit(tree);
  return found;
}

/** The site URL a link names, with query and fragment dropped, or `undefined` when it leaves the site. */
function linkedUrl(href: string, pageUrl: string): string | undefined {
  const raw = href.trim();
  if (raw === "" || raw.startsWith("#") || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(raw)) return undefined;
  try {
    return new URL(raw, `https://mizzen.invalid${pageUrl}`).pathname;
  } catch {
    return undefined;
  }
}

/** True when a link names a page this variant does not contain, whether it is written absolutely or relatively. */
function namesHidden(href: string, pageUrl: string, hidden: ReadonlySet<string>): boolean {
  if (hidden.has(href)) return true;
  const path = linkedUrl(href, pageUrl);
  return path !== undefined && hidden.has(path);
}

/**
 * Turns a link to a page this variant does not contain into its own text. A public page that linked to a private one
 * keeps its paragraph and loses the address and the anchor, so the reference is not published even as a dead URL.
 * Relative targets resolve against the page's own URL, so `../private/` is caught as well as `/private/`.
 */
export function redactPageLinks(page: Page, hidden: ReadonlySet<string>): Page {
  if (hidden.size === 0) return page;
  let html = page.html;
  html = html.replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (whole, href: string, text: string) =>
    namesHidden(href, page.url, hidden) ? text : whole,
  );
  let markdown = page.markdown;
  markdown = markdown.replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (whole, text: string, href: string) =>
    namesHidden(href, page.url, hidden) ? text : whole,
  );
  markdown = markdown.replace(/^(\[[^\]]+\]):\s*(\S+)\s*$/gm, (whole, label: string, href: string) =>
    namesHidden(href, page.url, hidden) ? `${label}:` : whole,
  );
  return html === page.html && markdown === page.markdown ? page : { ...page, html, markdown };
}

/** The pages a navigation item points at, in order. */
function urlsOf(item: NavItem): string[] {
  if ("children" in item) return item.children.flatMap(urlsOf);
  return [item.url];
}

/** Keeps only the navigation entries that name a page the variant publishes; drops groups left empty. */
export function filterNavigation(nav: NavTree, pages: ReadonlySet<string>): NavTree {
  const filter = (items: readonly NavItem[]): NavItem[] => {
    const kept: NavItem[] = [];
    for (const item of items) {
      if ("children" in item) {
        const children = filter(item.children);
        if (children.length > 0) kept.push({ ...item, children } satisfies NavGroup);
        continue;
      }
      if (pages.has(item.url)) kept.push(item);
    }
    return kept;
  };
  const out: Record<string, readonly NavItem[]> = {};
  for (const [name, items] of Object.entries(nav)) {
    // Keep the key even when nothing survives: a collection entry with no visible records is an empty list, not a
    // missing navigation file, and `nav.docs = []` is what the theme already reads.
    out[name] = filter(items);
  }
  return out;
}

/** SHA-256, lowercase hex. */
function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * The digest of every visibility rule that shaped a build, in URL order for the model's pages and name order for the
 * collections. Two builds with the same rules share it even when one was restricted to fewer audiences, so a host can
 * tell a policy change from a variant change.
 */
export function visibilityPolicy(config: SiteConfig, pages: readonly { readonly url: string; readonly visibility?: VisibilityValue }[]): string {
  const pageRules = [...pages]
    .sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0))
    .map((page) => ({ url: page.url, visibility: page.visibility ?? "public" }));
  const collections = Object.entries(config.collections)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, entry]) => ({ name, visibility: entry.visibility ?? "public" }));
  return hash(JSON.stringify({ version: 1, site: config.visibility ?? "public", collections, pages: pageRules }));
}

/** True when any page, collection, or the site itself declares a non-public rule. */
export function visibilityConfigured(config: SiteConfig, pages: readonly { readonly visibility?: VisibilityValue }[]): boolean {
  if (config.visibility !== undefined) return true;
  if (Object.values(config.collections).some((entry) => entry.visibility !== undefined)) return true;
  return pages.some((page) => !isPublicVisibility(page.visibility));
}

/** The access state a build carries when it is restricted to `audience`; a preview is private whatever its audience. */
export function siteAccessOf(
  config: SiteConfig,
  pages: readonly { readonly url: string; readonly visibility?: VisibilityValue }[],
  audience: readonly string[],
  preview?: { readonly canonicalBase: string; readonly commit?: string },
): SiteAccess {
  const policy = visibilityPolicy(config, pages);
  const sorted = [...new Set(audience)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const privateVariant = sorted.length > 0;
  const previewKey = preview === undefined ? "" : `${preview.canonicalBase}\0${preview.commit ?? ""}`;
  const cache: SiteAccess["cache"] = preview === undefined
    ? {
        scope: privateVariant ? "audience" : "public",
        key: hash(`${policy}\0${sorted.join(",")}`),
        directives: privateVariant ? ["private, no-store"] : ["public, max-age=300"],
      }
    : {
        scope: "preview",
        key: hash(`${policy}\0${sorted.join(",")}\0preview\0${previewKey}`),
        directives: ["private, no-store"],
      };
  return { version: 1, audience: sorted, policy, cache };
}

/**
 * Builds the manifest a host enforces: every resource this variant contains, the audiences it needs, the variant's
 * route, and one safe denied response. Resources the variant does not contain are absent, so the manifest itself never
 * discloses a private title or count.
 */
export function accessManifestOf(site: Site): AccessManifest | undefined {
  const access = site.access;
  if (access === undefined) return undefined;
  const resources: AccessManifestResource[] = [];
  for (const page of site.pages) {
    if (page.kind !== "doc") continue;
    resources.push({
      kind: "page",
      id: page.url,
      url: page.url,
      source: page.source.file,
      audiences: audiencesOf(page.visibility),
      private: !isPublicVisibility(page.visibility),
    });
  }
  for (const name of Object.keys(site.config.collections).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const visibility = site.config.collections[name]?.visibility;
    resources.push({
      kind: "collection",
      id: name,
      audiences: audiencesOf(visibility ?? site.config.visibility),
      private: !isPublicVisibility(visibility ?? site.config.visibility),
    });
  }
  resources.sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    version: 1,
    policy: access.policy,
    variant: {
      audience: access.audience,
      route: site.config.base === "" ? "/" : site.config.base,
      cache: access.cache,
    },
    denied: { status: 404, body: '{"error":"not_found","status":404}\n' },
    resources,
  };
}
