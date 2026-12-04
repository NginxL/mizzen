// acc-029-editorial-workflow-8: unpublished content appears only in an authorized preview build, and a page's preview request never publishes it in a public build
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { build } from "../../src/pipeline/build.ts";
import { buildModel } from "../../src/model/build.ts";
import { editorialSite, markdownPage, writeEditorialLock } from "./editorial-fixture.ts";

const DRAFT = "draft-canary-1926";
const SCHEDULED = "scheduled-canary-1926";

test("a draft with a preview request stays out of the public build and appears in an authorized preview", async () => {
  const parent = mkdtempSync(join(tmpdir(), "editorial-preview-"));
  try {
    const { site, theme } = editorialSite(parent, {
      "_data/editorial-policy.yml": ["default:", "  required: 1", ""].join("\n"),
      "guide/draft.md": markdownPage("Draft", DRAFT, "editorial:\n  preview: true"),
      "guide/later.md": markdownPage("Later", SCHEDULED, "editorial:\n  schedule: 2026-06-01"),
      "guide/live.md": markdownPage("Live", "published-canary-1926"),
    });
    writeEditorialLock(site, [
      { page: "guide/draft.md", state: "draft" },
      { page: "guide/later.md", state: "scheduled" },
    ]);

    const publicOut = join(parent, "out-public");
    await build({ root: site, out: publicOut, themeRoot: theme, defaultLayout: "doc", asOf: "2026-05-31" });
    for (const name of ["draft", "later"]) {
      assert.throws(() => readFileSync(join(publicOut, `guide/${name}/index.html`)), /ENOENT/, `${name} is not in the public build`);
    }
    assert.match(readFileSync(join(publicOut, "guide/live/index.html"), "utf8"), /published-canary-1926/);
    const publicQueue = readFileSync(join(publicOut, "editorial-queue.json"), "utf8");
    assert.equal(publicQueue.includes(DRAFT), false);
    assert.equal(publicQueue.includes(SCHEDULED), false);

    const previewOut = join(parent, "out-preview");
    const preview = await build({
      root: site,
      out: previewOut,
      themeRoot: theme,
      defaultLayout: "doc",
      asOf: "2026-05-31",
      preview: { canonicalBase: "https://preview.example.test", commit: "abc123" },
    });
    assert.equal(preview.diagnostics.some((finding) => finding.severity === "error"), false, JSON.stringify(preview.diagnostics));
    assert.match(readFileSync(join(previewOut, "guide/draft/index.html"), "utf8"), new RegExp(DRAFT));
    assert.match(readFileSync(join(previewOut, "guide/later/index.html"), "utf8"), new RegExp(SCHEDULED));

    const { site: model } = await buildModel(site, { asOf: "2026-05-31" });
    assert.equal(model.editorial?.preview, false);
    assert.deepEqual(model.editorial?.withheld.map(({ source }) => source).sort(), ["guide/draft.md", "guide/later.md"]);
    assert.equal(model.editorial?.queue.find((entry) => entry.source === "guide/draft.md")?.published, false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
