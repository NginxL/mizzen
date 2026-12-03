// acc-029-authoring-studio-10: the installed package's public API reads a page, edits a block, and returns a preview, while a stale or unauthorized write is rejected.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  editStudioBlock,
  listStudio,
  previewStudioPage,
  readStudioBlock,
  startStudioSession,
} from "../../src/authoring/studio.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "../authoring-studio-fixture.ts";

const hash = (text: string): string => createHash("sha256").update(text).digest("hex");

test("the public API reads, edits, and previews one page and rejects stale and unauthorized writes", async () => {
  const root = copyStudioFixture();
  try {
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const listing = await listStudio(session);
    assert.deepEqual(listing.pages.map((page) => page.url), ["/docs/", "/docs/guide/"]);

    const read = await readStudioBlock(session, { page: "/docs/", block: "edit-me" });
    assert.equal(read.status, "fresh");
    assert.equal(read.context?.markdown, "This paragraph is edited by the studio.");
    const page = join(root, read.context!.source);
    const before = readFileSync(page, "utf8");
    const saved = await editStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: hash(before),
      expected: read.context!.markdown,
      replacement: "The public client changed this paragraph.",
    });
    assert.equal(saved.status, "saved", saved.reason);
    assert.equal(saved.receipt?.action, "save-block");
    assert.equal(readFileSync(page, "utf8"), before.replace(read.context!.markdown, "The public client changed this paragraph."));

    const preview = await previewStudioPage(session, { page: "/docs/" });
    assert.equal(preview.status, "built", JSON.stringify(preview.diagnostics));
    assert.match(preview.preview?.html ?? "", /The public client changed this paragraph\./);
    assert.match(preview.preview?.diff ?? "", /\+The public client changed this paragraph\./);

    const external = "A different editor won.";
    writeFileSync(page, readFileSync(page, "utf8").replace("The public client changed this paragraph.", external));
    const stale = await editStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: hash(before.replace(read.context!.markdown, "The public client changed this paragraph.")),
      expected: "The public client changed this paragraph.",
      replacement: "The public client must not win.",
    });
    assert.equal(stale.status, "stale");
    assert.equal(stale.conflict?.current, external);

    const deniedSession = await startStudioSession({
      root,
      identity: STUDIO_IDENTITY,
      policy: studioPolicy({ capabilities: { read: true, write: false, execute: false, network: false, publish: false } }),
    });
    const denied = await editStudioBlock(deniedSession, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: hash(readFileSync(page, "utf8")),
      expected: external,
      replacement: "No policy, no write.",
    });
    assert.equal(denied.status, "denied");
    assert.equal(readFileSync(page, "utf8").includes("No policy, no write."), false);
  } finally {
    cleanupStudio(root);
  }
});
