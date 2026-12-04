/**
 * The provider-neutral search index: one versioned document per page, independent of Pagefind and of every external
 * provider. An adapter reads this form and maps it to its own schema, so all providers keep the same document identity.
 * This file exports no output, so the pipeline skips it.
 */
import type { Page, SearchDocument, SearchIndex, Site } from "../contracts/index.ts";
import { discoverVersions } from "../content/versions.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { visibleTo } from "../permissions/visibility.ts";
import {
  filterPlan,
  indexablePages,
  sectionOf,
  searchableRecords,
  valuesOf,
  type SearchableRecord,
} from "./search-shared.ts";

export type { SearchDocument, SearchIndex } from "../contracts/search-migration.ts";

/** The index manifest version; a reader refuses any other value. */
export const SEARCH_INDEX_VERSION = 1;

/** The characters of a page body the index keeps when the config sets no `search.text`. */
const DEFAULT_TEXT = 300;

/** The index for one audience's documents, with its digest recomputed. */
export function indexOf<T extends SearchDocument>(
  audience: readonly string[], documents: readonly T[],
): SearchIndex<T> {
  return {
    version: SEARCH_INDEX_VERSION,
    audience,
    digest: sha256(canonicalJson(documents)),
    documents,
  };
}

/** A page's body, trimmed to `limit` characters. A title and its headings stay searchable through `title`. */
function textOfPage(page: Page, limit: number): string {
  const body = page.markdown.trim();
  return body.length > limit ? body.slice(0, limit) : body;
}

/** A page's stable identity: a record names its collection and id, so a source or URL move keeps the identity. */
function idOf(page: Page): string {
  const record = page.record;
  return record === undefined
    ? `${page.lang}:${page.source.file}`
    : `${page.lang}:${record.collection}:${record.id}`;
}

/** The facets one page contributes: its URL section, and a record's collection and declared filter values. */
function facetsOf(
  page: Page,
  record: SearchableRecord | undefined,
  skipped: readonly string[],
  base: string,
): Record<string, readonly string[]> {
  const facets: Record<string, readonly string[]> = { section: [sectionOf(page.url, base)] };
  if (record === undefined) return facets;
  facets.collection = [record.collection];
  for (const field of record.config.filters ?? []) {
    if (skipped.includes(field)) continue;
    const values = valuesOf(record.fields[field]);
    if (values.length > 0) facets[field] = values;
  }
  return facets;
}

/**
 * Builds the provider-neutral index from the site model. Every document carries a stable id, URL, block, locale,
 * documentation version, resolved visibility, title, body text, and facets, so any adapter can map it without looking at
 * a page. A site with `search: false` gets an empty index, and record pages their collection keeps out stay out.
 *
 * The function reads only the model: the same site always gives the same documents in the same order and the same
 * digest.
 */
export function searchIndex(site: Site): SearchIndex {
  const audience = site.access?.audience ?? [];
  if (site.config.search === false) return indexOf(audience, []);
  const limit = site.config.search.text ?? DEFAULT_TEXT;
  const records = searchableRecords(site);
  const byUrl = new Map(records.map((record) => [record.page.url, record]));
  const plan = filterPlan(site, records, () => {});
  const versions = new Map<Page, string | null>();
  for (const entry of discoverVersions(site.pages)) versions.set(entry.page, entry.version);

  const documents = indexablePages(site, records).map(
    (page): SearchDocument => {
      const record = byUrl.get(page.url);
      return {
        id: idOf(page),
        url: page.url,
        block: page.blocks?.[0]?.id ?? null,
        lang: page.lang,
        version: versions.get(page) ?? null,
        visibility: page.visibility ?? "public",
        title: page.title,
        text: textOfPage(page, limit),
        facets: facetsOf(page, record, plan.skipped[record?.collection ?? ""] ?? [], site.config.base),
      };
    },
  );
  return indexOf(audience, documents);
}

/**
 * The same index restricted to what `audience` may read, with a recomputed digest. An empty audience is the public
 * default, so a private or audience-only document never reaches a public destination.
 */
export function visibleIndex(index: SearchIndex, audience: readonly string[]): SearchIndex {
  return indexOf(audience, index.documents.filter((document) => visibleTo(document.visibility, audience)));
}
