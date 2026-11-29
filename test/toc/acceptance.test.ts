import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Layout } from "../../src/contracts/index.ts";
import { buildModel } from "../../src/model/build.ts";
import { DEFAULT_TOC } from "../../src/model/toc.ts";

const SITE = fileURLToPath(new URL("./fixtures/site", import.meta.url));
const expected = JSON.parse(readFileSync(new URL("./fixtures/expected.json", import.meta.url), "utf8")) as {
  readonly site: { readonly toc: unknown };
  readonly pages: Readonly<Record<string, { readonly toc: unknown; readonly headings: readonly unknown[]; readonly listed: readonly string[] }>>;
};

/** What a theme does with the TOC fields: list the headings inside the page's range, minus the excluded ones. */
const layout: Layout = ({ page }) => {
  const range = page.toc ?? DEFAULT_TOC;
  if (range === false) return { type: "toc", listed: [] };
  return { type: "toc", listed: page.headings.filter((h) => h.toc !== false && h.depth >= range.min && h.depth <= range.max).map((h) => h.id) };
};

test("a test layout receives the TOC props the fixture's expected model describes", async () => {
  const { site, diagnostics } = await buildModel(SITE);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(site.config.toc, expected.site.toc);
  for (const [source, want] of Object.entries(expected.pages)) {
    const page = site.pages.find((candidate) => candidate.source.file === source);
    assert.ok(page, `${source} is built`);
    assert.deepEqual(page.toc, want.toc, `${source} toc`);
    assert.deepEqual(
      page.headings.map(({ depth, id, text, toc }) => ({ depth, id, text, ...(toc === false ? { toc } : {}) })),
      want.headings,
      `${source} headings`,
    );
    const props = { site, page, trail: [], pager: {}, head: { title: page.title, meta: [], links: [], jsonLd: [] }, islands: [], renderComponent: () => "" };
    assert.deepEqual((layout(props as never) as { listed: string[] }).listed, want.listed, `${source} listed`);
  }
  assert.equal(site.pages.filter((page) => page.kind === "doc").length, Object.keys(expected.pages).length);
});
