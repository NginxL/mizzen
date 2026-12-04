// acc-029-editorial-workflow-3: a review comment is bound to a page, block, and span, and a changed or removed block leaves it open or stale rather than resolving it
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { EditorialEntry } from "../../src/contracts/index.ts";
import { addComment, commentStatuses, resolveComment } from "../../src/editorial/index.ts";
import { buildModel } from "../../src/model/build.ts";
import { editorialEntry, editorialSite, markdownPage } from "./editorial-fixture.ts";

const POS = { file: "reviews/comments.json", line: 2, column: 3, endLine: 2, endColumn: 11 };

function pageOf(built: Awaited<ReturnType<typeof buildModel>>, file: string) {
  const page = built.site.pages.find((candidate) => candidate.source.file === file);
  assert.ok(page, `${file} is in the model`);
  return page;
}

test("a comment follows its block through a change and a removal without ever resolving itself", async () => {
  const parent = mkdtempSync(join(tmpdir(), "editorial-comments-"));
  try {
    const { site } = editorialSite(parent, {
      "guide/install.md": markdownPage("Install", "<!-- {#claim} -->\nInstall the package."),
    });

    const first = await buildModel(site, { updateBlocks: true });
    const page = pageOf(first, "guide/install.md");
    const block = page.blocks?.find((candidate) => candidate.id === "claim");
    assert.ok(block, "the page records the declared block");
    assert.equal(typeof block.fingerprint, "string");

    let entry: EditorialEntry = editorialEntry({ page: "guide/install.md", state: "in-review" });
    const added = addComment(
      entry,
      {
        id: "scope",
        author: "grace",
        body: "Name the package.",
        block: "claim",
        span: { file: "guide/install.md", line: 3, column: 1, endLine: 3, endColumn: 21 },
        at: "2026-01-02",
        ...(block.fingerprint === undefined ? {} : { fingerprint: block.fingerprint }),
      },
      POS,
    );
    assert.deepEqual(added.diagnostics, []);
    entry = added.entry;
    assert.equal(entry.comments?.[0]?.body, "Name the package.");
    assert.deepEqual(commentStatuses(entry.comments ?? [], page.blocks), [{ id: "scope", block: "claim", state: "open" }]);

    writeFileSync(join(site, "guide/install.md"), markdownPage("Install", "<!-- {#claim} -->\nInstall the package with npm."));
    const changed = await buildModel(site, { updateBlocks: true });
    const changedPage = pageOf(changed, "guide/install.md");
    assert.notEqual(changedPage.blocks?.find((candidate) => candidate.id === "claim")?.fingerprint, block.fingerprint);
    assert.deepEqual(commentStatuses(entry.comments ?? [], changedPage.blocks), [{ id: "scope", block: "claim", state: "stale" }]);
    assert.equal(entry.comments?.[0]?.resolved, undefined, "the changed block did not resolve the comment");

    writeFileSync(join(site, "guide/install.md"), markdownPage("Install", "A different sentence."));
    const removed = await buildModel(site, { updateBlocks: true });
    const removedPage = pageOf(removed, "guide/install.md");
    assert.equal(removedPage.blocks?.some((candidate) => candidate.id === "claim"), false);
    assert.deepEqual(commentStatuses(entry.comments ?? [], removedPage.blocks), [{ id: "scope", block: "claim", state: "stale" }]);
    assert.equal(entry.comments?.[0]?.resolved, undefined, "the removed block did not resolve the comment");

    const resolved = resolveComment(entry, "scope");
    assert.deepEqual(resolved.diagnostics, []);
    assert.deepEqual(commentStatuses(resolved.entry.comments ?? [], removedPage.blocks), [{ id: "scope", block: "claim", state: "resolved" }]);
    assert.equal(resolveComment(entry, "other").diagnostics[0]?.id, "editorial.comment-unknown");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a comment names a valid id, author, body, block, and span, and a duplicate is refused", () => {
  const entry = editorialEntry({ page: "guide/install.md", state: "in-review" });
  const bad = addComment(
    entry,
    { id: "bad id", author: "", body: " ", block: "Not A Block", span: { file: "a.md", line: 0, column: 1, endLine: 1, endColumn: 1 } },
    POS,
  );
  assert.deepEqual(bad.diagnostics.map((finding) => finding.id).sort(), [
    "editorial.comment-author",
    "editorial.comment-block",
    "editorial.comment-body",
    "editorial.comment-id",
    "editorial.comment-span",
  ]);
  assert.equal(bad.entry, entry);
  assert.deepEqual(bad.diagnostics[0]?.pos, POS);

  const added = addComment(entry, { id: "scope", author: "grace", body: "Name the package.", block: "claim" });
  assert.deepEqual(added.diagnostics, []);
  const duplicate = addComment(added.entry, { id: "scope", author: "linus", body: "Again.", block: "claim" });
  assert.equal(duplicate.diagnostics[0]?.id, "editorial.comment-duplicate");
  assert.equal(duplicate.entry.comments?.length, 1);
});
