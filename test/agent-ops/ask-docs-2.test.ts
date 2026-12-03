// acc-029-ask-docs-2: retrieval indexes the same built content that the HTML and Markdown twins are written from
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAskIndex, contentSnapshot } from "../../src/knowledge/ask.ts";
import { INSTALL_BLOCK, askFixture } from "./ask-docs-fixture.ts";

test("every indexed block carries the built snapshot, page, span, and source text", async () => {
  const fixture = await askFixture();
  try {
    const { index, site } = fixture;
    assert.equal(index.snapshot, contentSnapshot(site));
    assert.equal(index.snapshot, buildAskIndex(site, { version: "v1" }).snapshot, "the same model gives the same snapshot");
    assert.equal(index.locale, "en");

    const install = index.items.find((item) => item.page === "install.md" && item.block === INSTALL_BLOCK);
    assert.ok(install, "the declared heading is indexed");
    assert.equal(install.span, "install.md:5:1-5:20");
    assert.equal(install.url, "/install/");
    assert.match(install.text, /Install/);

    const paragraph = index.items.find((item) => item.page === "install.md" && item.text.includes("npm install mizzen"));
    assert.ok(paragraph, "the paragraph under the heading is indexed");
    assert.match(paragraph.text, /Run `npm install mizzen`/);

    const page = site.pages.find((candidate) => candidate.source.file === "install.md")!;
    assert.ok(page.html.includes(`data-src="${install.span}"`), "the HTML block carries the indexed span");
    assert.ok(page.markdown.includes("npm install mizzen"), "the Markdown twin carries the indexed text");
    assert.equal(install.snapshot, index.snapshot);
  } finally {
    fixture.cleanup();
  }
});

test("an explicit build hash names every retrieved item", async () => {
  const fixture = await askFixture();
  try {
    const index = buildAskIndex(fixture.site, { version: "v1", snapshot: "build-hash-1866" });
    assert.ok(index.items.length > 0);
    assert.deepEqual(new Set(index.items.map((item) => item.snapshot)), new Set(["build-hash-1866"]));
  } finally {
    fixture.cleanup();
  }
});

test("every page's blocks are indexed in document order", async () => {
  const fixture = await askFixture();
  try {
    const items = fixture.index.items.filter((item) => item.page === "install.md");
    assert.equal(items[0]!.block, INSTALL_BLOCK);
    assert.ok(items.length >= 2, "the heading and its paragraph are indexed");
    const positions = items.map((item) => item.source.line);
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
    assert.equal(new Set(fixture.index.items.map((item) => item.id)).size, fixture.index.items.length);
    for (const item of fixture.index.items) {
      const page = fixture.site.pages.find((candidate) => candidate.source.file === item.page)!;
      assert.ok(page.html.includes(`data-src="${item.span}"`), `${item.id} has its span in the HTML twin`);
    }
  } finally {
    fixture.cleanup();
  }
});
