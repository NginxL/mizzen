import type { NavGroup, NavItem, NavLink, Page, Site } from "../contracts/index.ts";
import { isAppPage } from "./app-pages.ts";

/** Compares by code point, never by locale. */
export function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** True for a navigation item that names a group of links rather than a link. */
export function isGroup(item: NavItem): item is NavGroup {
  return "children" in item;
}

/** Collapses every run of whitespace to one space, so a title or summary never breaks a line. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** True when `url` is under `prefix`, observing path-segment boundaries (the same rule as `navState`). */
function under(url: string, prefix: string): boolean {
  if (!url.startsWith(prefix)) return false;
  if (prefix.endsWith("/")) return true;
  const boundary = url.charAt(prefix.length);
  return boundary === "" || boundary === "/";
}

/** The list the reading order follows: the sidebar's list (`main`, else `docs`, else the first by name). */
export function navList(site: Site): readonly NavItem[] {
  for (const name of ["main", "docs"]) {
    const items = site.nav[name];
    if (items !== undefined) return items;
  }
  const names = Object.keys(site.nav).sort(byCodePoint);
  return names.length > 0 ? (site.nav[names[0]!] ?? []) : [];
}

/**
 * Every doc page, in reading order: the navigation's leaves first, a section's `match` pages expanded where the
 * section sits, then the pages the navigation does not list, sorted by URL. App pages are left out, and so is a link
 * to an external address or to a page the model does not have.
 */
export function readingOrder(site: Site): Page[] {
  const docs = new Map<string, Page>();
  for (const page of site.pages) {
    if (page.kind !== "doc" || isAppPage(page.url, { pages: site.pages })) continue;
    // A view is another rendering of a record, not another page of the docs.
    if (page.record?.view !== undefined) continue;
    // A list page is a view over records that are already in the full text, not a document of its own.
    if (page.list !== undefined) continue;
    // A collection may opt out of the full text; its pages still build and still have twins.
    if (page.record !== undefined && site.config.collections[page.record.collection]?.llms === false) continue;
    docs.set(page.url, page);
  }

  const ordered: Page[] = [];
  const seen = new Set<string>();
  const add = (page: Page): void => {
    if (seen.has(page.url)) return;
    seen.add(page.url);
    ordered.push(page);
  };

  const expand = (link: NavLink): void => {
    const page = docs.get(link.url);
    if (page !== undefined) add(page);
    if (link.match === undefined) return;
    const section = [...docs.values()].sort((a, b) => byCodePoint(a.url, b.url));
    for (const candidate of section) {
      if (candidate.url !== link.url && under(candidate.url, link.match)) add(candidate);
    }
  };

  const visit = (items: readonly NavItem[]): void => {
    for (const item of items) {
      if (isGroup(item)) visit(item.children);
      else expand(item);
    }
  };
  visit(navList(site));

  for (const page of [...docs.values()].sort((a, b) => byCodePoint(a.url, b.url))) add(page);
  return ordered;
}
