// acc-029-authoring-studio-8: an external change after a read refuses the save and returns the current hash, span, and text instead of overwriting it.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { editStudioBlock, readStudioBlock, startStudioSession } from "../../src/authoring/studio.ts";
import { sha256 } from "../../src/data/lock.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "../authoring-studio-fixture.ts";

test("a stale session cannot overwrite an externally modified file", async () => {
  const root = copyStudioFixture();
  try {
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const read = await readStudioBlock(session, { page: "/docs/", block: "edit-me" });
    assert.ok(read.context !== undefined);
    const source = read.context.source;
    const page = join(root, source);
    const original = readFileSync(page, "utf8");
    const external = original.replace("This paragraph is edited by the studio.", "A different process changed this.");
    writeFileSync(page, external);

    const result = await editStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: sha256(original),
      expected: read.context.markdown,
      replacement: "The studio must not win.",
    });
    assert.equal(result.status, "stale");
    assert.equal(result.conflict?.kind, "external-change");
    assert.equal(result.conflict?.source, source);
    assert.equal(result.conflict?.current, "A different process changed this.");
    assert.equal(readFileSync(page, "utf8"), external, "the externally modified file is untouched");
  } finally {
    cleanupStudio(root);
  }
});
