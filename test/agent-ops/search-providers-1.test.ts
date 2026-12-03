// acc-029-search-providers-1: the provider-neutral index keeps stable identity, URL, block, locale, version, facets, and visibility
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { buildModel } from "../../src/model/build.ts";
import { SEARCH_INDEX_VERSION, searchIndex, visibleIndex } from "../../src/outputs/search-index.ts";
import { site, withSite } from "../data-record-site.ts";
import { withSearchIndex } from "../search-runtime.ts";

test("the shared fixture becomes one versioned document per kept page, in URL order", async () => {
  await withSearchIndex((index) => {
    assert.equal(index.version, SEARCH_INDEX_VERSION);
    assert.deepEqual(index.audience, [], "the fixture is the public variant");
    assert.match(index.digest, /^[0-9a-f]{64}$/);
    assert.deepEqual(
      index.documents.map((document) => document.url),
      ["/posts/alpha/", "/posts/beta/", "/posts/gamma/"],
      "the record left out by search: false is absent and URL order is kept",
    );

    const alpha = index.documents[0]!;
    assert.equal(alpha.id, "en:posts:alpha", "a record names its collection and id, not its permalink");
    assert.equal(alpha.block, null, "a site without a block lock writes no block id");
    assert.equal(alpha.lang, "en");
    assert.equal(alpha.version, null);
    assert.equal(alpha.visibility, "public");
    assert.equal(alpha.title, "Alpha");
    assert.equal(alpha.text, "# Alpha\n\nSearchable body about caching.");
    assert.deepEqual(alpha.facets, {
      section: ["posts"],
      collection: ["posts"],
      status: ["published"],
      tags: ["news", "release"],
    });
  });
});

test("two builds of the same fixture give the same documents and digest, and a schema round-trip keeps identity", async () => {
  await withSearchIndex(async (first) => {
    await withSearchIndex((second) => {
      assert.deepEqual(second, first);
      const copy = JSON.parse(JSON.stringify(first)) as typeof first;
      assert.deepEqual(copy, first, "an adapter that reads the fixture schema keeps every document");
    });
  });
});

test("a public destination receives no restricted record or private title", async () => {
  const files = {
    "mizzen.yml": ["title: Visibility", "url: https://example.test", ""].join("\n"),
    "guide.md": ["---", "title: Public guide", "---", "", "Public body.", ""].join("\n"),
    "handbook.md": ["---", "title: Staff handbook", "visibility: [staff]", "---", "", "Staff body.", ""].join("\n"),
  };
  const root = site(files);
  try {
    const result = await buildModel(root, { audience: ["staff"] });
    const index = searchIndex(result.site);
    assert.deepEqual(index.audience, ["staff"]);
    assert.ok(
      index.documents.some((document) => document.title === "Staff handbook"),
      "the staff variant holds the restricted page",
    );

    const publicIndex = visibleIndex(index, []);
    assert.deepEqual(
      publicIndex.documents.map((document) => document.title),
      ["Public guide"],
      "a public destination gets only what the public may read",
    );
    assert.equal(JSON.stringify(publicIndex).includes("Staff handbook"), false);
    assert.notEqual(publicIndex.digest, index.digest, "the filtered index has its own digest");

    const staffIndex = visibleIndex(index, ["staff"]);
    assert.equal(staffIndex.documents.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the body text is capped where the config sets search.text", async () => {
  const files = {
    "mizzen.yml": ["title: Short", "url: https://example.test", "search: {text: 5}", ""].join("\n"),
    "guide.md": ["---", "title: Guide", "---", "", "A long body that is trimmed.", ""].join("\n"),
  };
  await withSite(files, async (_root, result) => {
    const [document] = searchIndex(result.site).documents;
    assert.equal(document?.text, "A lon");
  });
});
