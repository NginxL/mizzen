// acc-029-authoring-studio-7: a valid save builds an incremental local preview with the page diff, and a failing build keeps the last healthy preview and reports diagnostics.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { editStudioBlock, previewStudioPage, readStudioBlock, startStudioSession } from "../../src/authoring/studio.ts";
import { sha256 } from "../../src/data/lock.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "../authoring-studio-fixture.ts";

test("a valid save builds a preview with a diff, and a failing build preserves the healthy preview", async () => {
  const root = copyStudioFixture();
  try {
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const read = await readStudioBlock(session, { page: "/docs/", block: "edit-me" });
    assert.ok(read.context !== undefined);
    const page = join(root, read.context.source);
    const replacement = "This paragraph was previewed.";
    const saved = await editStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: sha256(readFileSync(page, "utf8")),
      expected: read.context.markdown,
      replacement,
    });
    assert.equal(saved.status, "saved", saved.reason);

    const built = await previewStudioPage(session, { page: "/docs/" });
    assert.equal(built.status, "built", JSON.stringify(built.diagnostics));
    assert.equal(built.preview?.healthy, true);
    assert.match(built.preview?.html ?? "", /This paragraph was previewed\./);
    assert.match(built.preview?.diff ?? "", /\+This paragraph was previewed\./);
    assert.ok(built.preview?.html?.includes("<html"));

    writeFileSync(page, "---\ntitle: [\n---\n# Home\n");
    const failed = await previewStudioPage(session, { page: "/docs/", previous: built.preview });
    assert.equal(failed.status, "failed");
    assert.ok(failed.diagnostics.some((diagnostic) => diagnostic.severity === "error"));
    assert.deepEqual(failed.preserved, built.preview);
    assert.equal(failed.preview, undefined);
  } finally {
    cleanupStudio(root);
  }
});
