// acc-029-authoring-studio-4: a block save rewrites only the selected span, so front matter, whitespace, line endings, and every other block keep their exact bytes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { editStudioBlock, readStudioBlock, startStudioSession } from "../../src/authoring/studio.ts";
import { sha256 } from "../../src/data/lock.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "../authoring-studio-fixture.ts";

test("editing a block keeps unrelated front matter, whitespace, and blocks byte for byte", async () => {
  const root = copyStudioFixture();
  try {
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const read = await readStudioBlock(session, { page: "/docs/", block: "edit-me" });
    assert.ok(read.context !== undefined);
    const page = join(root, read.context.source);
    const original = readFileSync(page, "utf8");
    const replacement = "This paragraph now names the studio.";
    const result = await editStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      snapshot: read.snapshot,
      sourceHash: sha256(original),
      expected: read.context.markdown,
      replacement,
    });
    assert.equal(result.status, "saved", result.reason);
    assert.equal(result.block?.markdown, replacement);
    assert.equal(readFileSync(page, "utf8"), original.replace(read.context.markdown, replacement));
    assert.ok(readFileSync(page, "utf8").startsWith("---\ntitle: Home\n"));
    assert.ok(readFileSync(page, "utf8").includes("<!-- {#second-block} -->\nThe second paragraph stays exactly as it is.\n"));
  } finally {
    cleanupStudio(root);
  }
});
