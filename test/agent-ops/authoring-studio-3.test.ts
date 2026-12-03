// acc-029-authoring-studio-3: a block id resolves to its file and exact span, and a removed block or a span that moved is reported stale.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readStudioBlock, startStudioSession } from "../../src/authoring/studio.ts";
import { cleanupStudio, copyStudioFixture, STUDIO_IDENTITY, studioPolicy } from "../authoring-studio-fixture.ts";

test("a block read carries the exact source file, span, fingerprint, and text", async () => {
  const root = copyStudioFixture();
  try {
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const read = await readStudioBlock(session, { page: "/docs/", block: "edit-me" });
    assert.equal(read.status, "fresh");
    assert.equal(read.context?.source, "docs/index.md");
    assert.equal(read.context?.markdown, "This paragraph is edited by the studio.");
    assert.equal(read.context?.span.file, "docs/index.md");
    assert.match(read.context?.fingerprint ?? "", /^[0-9a-f]{64}$/);
  } finally {
    cleanupStudio(root);
  }
});

test("a changed block and a moved span are stale, and a removed block is removed", async () => {
  const root = copyStudioFixture();
  try {
    const session = await startStudioSession({ root, identity: STUDIO_IDENTITY, policy: studioPolicy() });
    const first = await readStudioBlock(session, { page: "/docs/", block: "edit-me" });
    assert.ok(first.context !== undefined);
    const page = join(root, "docs/index.md");
    const original = readFileSync(page, "utf8");

    writeFileSync(page, original.replace("This paragraph is edited by the studio.", "An external edit landed."));
    const changed = await readStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      expectedFingerprint: first.context.fingerprint,
    });
    assert.equal(changed.status, "stale");
    assert.match(changed.reason ?? "", /text changed/);

    writeFileSync(page, original.replace("<!-- {#edit-me} -->", "<!-- {#edit-me} -->\nA new line moved the span."));
    const moved = await readStudioBlock(session, {
      page: "/docs/",
      block: "edit-me",
      expectedSpan: first.context.span,
    });
    assert.equal(moved.status, "stale");
    assert.match(moved.reason ?? "", /span moved/);

    writeFileSync(page, original.replace("<!-- {#edit-me} -->\nThis paragraph is edited by the studio.\n", ""));
    const removed = await readStudioBlock(session, { page: "/docs/", block: "edit-me" });
    assert.equal(removed.status, "removed");
  } finally {
    cleanupStudio(root);
  }
});
