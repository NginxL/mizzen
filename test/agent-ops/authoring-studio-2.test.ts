// acc-029-authoring-studio-2: listing returns permitted page URLs, source paths, blocks, collections, and assets, and a private path stays absent.
import assert from "node:assert/strict";
import { test } from "node:test";
import { listStudio, startStudioSession } from "../../src/authoring/studio.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "../authoring-studio-fixture.ts";

test("the listing names the permitted pages, blocks, and assets and omits a private path", async () => {
  const root = copyStudioFixture();
  try {
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const listing = await listStudio(session);
    assert.deepEqual(listing.pages.map((page) => page.url), ["/docs/", "/docs/guide/"]);
    assert.deepEqual(listing.pages.map((page) => page.source), ["docs/index.md", "docs/guide.md"]);
    const home = listing.pages[0]?.blocks.map((block) => block.id) ?? [];
    assert.equal(home[0], "home");
    assert.ok(home.includes("edit-me"));
    assert.ok(home.includes("second-block"));
    const guide = listing.pages[1]?.blocks.map((block) => block.id) ?? [];
    assert.equal(guide[0], "guide");
    assert.ok(guide.includes("install"));
    assert.deepEqual(listing.assets.map((asset) => asset.path), ["assets/mark.svg"]);
    assert.ok((listing.assets[0]?.size ?? 0) > 0);
    assert.match(listing.assets[0]?.sha256 ?? "", /^[0-9a-f]{64}$/);
    assert.deepEqual(listing.collections, []);
    assert.equal(listing.snapshot.id, session.snapshot.id);
    assert.ok(!listing.pages.some((page) => page.source.includes("private")), "a private path is absent");
  } finally {
    cleanupStudio(root);
  }
});
