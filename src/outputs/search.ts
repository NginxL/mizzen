import * as pagefind from "pagefind";
import type { Page, Site } from "../contracts/index.ts";
import type { Output, OutputContext, OutputFile } from "../contracts/output.ts";
import {
  byCodePoint,
  escapeAttribute,
  filterPlan,
  indexablePages,
  searchableRecords,
  sectionOf,
  sortPlan,
  sortValue,
  textOf,
  valuesOf,
  type SearchableRecord,
} from "./search-shared.ts";

/** The folder the index lands in, relative to the output folder; the search client loads `/pagefind/pagefind.js`. */
const FOLDER = "pagefind";

/** One `<meta>` tag with the given attributes and a `content` value, escaped for a double-quoted attribute. */
function contentMeta(attributes: string, value: string): string {
  return `<meta ${attributes} content="${escapeAttribute(value)}">`;
}

/**
 * The document Pagefind reads for one page: the model's rendered body inside the `data-pagefind-body` element, so
 * the theme's chrome never enters the index, plus the title as metadata and the section as a filter for the result
 * list. The language comes from the page, so Pagefind splits `fa` pages into their own index. Rendering the page
 * again through the theme would repeat its layout diagnostics, so the model's already-rendered body is used.
 *
 * A record page also carries its declared metadata, filters, sort values, and aliases. They are `<meta>` tags in the
 * head, so they are searchable and returned to the theme without becoming page text.
 */
function documentOf(
  page: Page,
  section: string,
  record: SearchableRecord | undefined,
  skipped: readonly string[],
  sorts: Readonly<Record<string, string>>,
): string {
  const head = [
    contentMeta('data-pagefind-meta="title[content]"', page.title),
    contentMeta('data-pagefind-filter="section[content]"', section),
  ];
  const description = textOf(page.frontMatter.description);
  if (description !== undefined) {
    head.push(contentMeta('name="description" data-pagefind-meta="description[content]"', description));
  }
  if (record !== undefined) {
    head.push(contentMeta('data-pagefind-filter="collection[content]"', record.collection));
    for (const field of record.config.filters ?? []) {
      if (skipped.includes(field)) continue;
      for (const value of valuesOf(record.fields[field])) {
        head.push(contentMeta(`data-pagefind-filter="${escapeAttribute(field)}[content]"`, value));
      }
    }
    for (const field of record.config.meta ?? []) {
      const value = valuesOf(record.fields[field]).join(", ");
      if (value !== "") head.push(contentMeta(`data-pagefind-meta="${escapeAttribute(field)}[content]"`, value));
    }
    for (const field of Object.keys(sorts)) {
      const value = sortValue(record, field);
      if (value !== undefined) head.push(`<meta data-pagefind-sort="${escapeAttribute(field)}:${escapeAttribute(value)}">`);
    }
    const aliases = valuesOf(record.config.aliases === undefined ? undefined : record.fields[record.config.aliases]);
    if (aliases.length > 0) head.push(contentMeta('data-pagefind-meta="aliases[content]"', aliases.join(" ")));
  }
  return [
    "<!DOCTYPE html>",
    `<html lang="${escapeAttribute(page.lang)}" dir="${page.dir}">`,
    "<head>",
    ...head,
    "</head>",
    `<body><article data-pagefind-body>${page.html}</article></body>`,
    "</html>",
  ].join("");
}

/** Reports Pagefind's error strings as diagnostics, so a build never fails silently when indexing breaks. */
function reportErrors(ctx: OutputContext, page: Page | undefined, errors: readonly string[]): void {
  for (const message of errors) {
    ctx.report({
      id: "search.index-failed",
      severity: "error",
      message: page === undefined ? `Pagefind could not build the search index: ${message}` : `Pagefind could not index ${page.url}: ${message}`,
      ...(page === undefined ? {} : { pos: page.source }),
      help: "Check the page's HTML and the Pagefind version, then run the build again.",
    });
  }
}

/**
 * Writes a Pagefind index to `pagefind/`: one record per doc page, taken from the page's rendered HTML, so
 * `data-pagefind-body` keeps chrome out and Pagefind's language detection gives `fa` pages their own index. Each
 * record carries the page title as metadata and its first URL folder as a `section` filter, which the search dialog
 * groups results by. A page with `search: false` in its front matter is left out, and `search: false` in the site
 * config writes no index at all.
 *
 * A collection's `search` settings add record metadata, filters, sort values, and aliases. A record whose own `search`
 * field is `false`, and a named view of a record, stays out. A free-text filter or a sort field that is not a date,
 * number, or short text is reported once and left out.
 *
 * Pagefind writes to disk, so the index is built and read back in memory as the output contract asks; files come
 * back under `pagefind/`, sorted by path. Pagefind errors are diagnostics, not throws.
 */
export const search: Output = {
  name: "search",
  async run(site: Site, ctx: OutputContext): Promise<readonly OutputFile[]> {
    if (site.config.search === false) return [];

    const records = searchableRecords(site);
    const byUrl = new Map(records.map((record) => [record.page.url, record]));
    const pages = indexablePages(site, records);
    if (pages.length === 0) return [];

    const filters = filterPlan(site, records, (diagnostic) => ctx.report(diagnostic));
    const sorts = sortPlan(site, records, (diagnostic) => ctx.report(diagnostic));

    const created = await pagefind.createIndex();
    if (created.index === undefined) {
      reportErrors(ctx, undefined, created.errors);
      await pagefind.close();
      return [];
    }

    try {
      const index = created.index;
      for (const page of pages) {
        const record = byUrl.get(page.url);
        const content = documentOf(
          page,
          sectionOf(page.url, site.config.base),
          record,
          record === undefined ? [] : (filters.skipped[record.collection] ?? []),
          record === undefined ? {} : (sorts[record.collection] ?? {}),
        );
        const added = await index.addHTMLFile({ url: page.url, content });
        reportErrors(ctx, page, added.errors);
      }

      const { files, errors } = await index.getFiles();
      reportErrors(ctx, undefined, errors);
      return files
        .map((file) => ({ path: `${site.network?.projects.find((project) => project.current)?.search ?? FOLDER}/${file.path}`, contents: file.content }))
        .sort((a, b) => byCodePoint(a.path, b.path));
    } finally {
      await pagefind.close();
    }
  },
};
