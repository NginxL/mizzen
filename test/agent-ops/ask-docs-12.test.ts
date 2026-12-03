// acc-029-ask-docs-12: the installed interface answers and declines from a real build with a fake provider
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { build } from "../../src/pipeline/build.ts";
import { buildModel } from "../../src/model/build.ts";
import { askDocs, buildAskIndex } from "../../src/knowledge/ask.ts";
import { INTERNAL_CANARY, askFixture, fakeProvider } from "./ask-docs-fixture.ts";

function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

test("a fake provider answers from the installed interface with the build's own hash and block citations", async () => {
  const fixture = await askFixture(["internal"]);
  const parent = mkdtempSync(join(tmpdir(), "ask-e2e-"));
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const out = join(parent, "out");
    await build({ root: fixture.root, out, themeRoot: theme, defaultLayout: "doc", updateBlocks: true, audience: ["internal"] });

    const manifest = JSON.parse(readFileSync(join(out, ".mizzen/manifest.json"), "utf8")) as {
      build: { hash: string };
    };
    const built = await buildModel(fixture.root, { updateBlocks: true, audience: ["internal"] });
    assert.deepEqual(built.diagnostics, []);
    const index = buildAskIndex(built.site, { version: "v1", snapshot: manifest.build.hash });
    assert.equal(index.snapshot, manifest.build.hash);

    const { provider, requests } = fakeProvider(() => ({
      status: "answered",
      text: "Run npm install mizzen.",
      citations: [{ page: "install.md", block: "install" }],
    }));
    const answer = await askDocs(index, provider, { query: "How do I install mizzen?", audience: [] });
    assert.equal(answer.status, "answered");
    assert.equal(answer.snapshot, manifest.build.hash);
    assert.equal(answer.locale, "en");
    assert.equal(answer.versionLabel, "v1");
    assert.equal(answer.citations.length, 1);

    const citation = answer.citations[0]!;
    assert.equal(citation.page, "install.md");
    assert.equal(citation.block, "install");
    assert.equal(citation.span, "install.md:5:1-5:20");
    assert.equal(citation.href, "/install/#install");

    const html = readFileSync(join(out, "install", "index.html"), "utf8");
    assert.ok(html.includes(`data-src="${citation.span}"`), "the built HTML carries the cited span");
    const page = built.site.pages.find((candidate) => candidate.source.file === "install.md")!;
    assert.ok(page.markdown.includes("npm install mizzen"), "the Markdown twin is the same content");
    assert.equal(JSON.stringify(requests[0]!.context).includes(INTERNAL_CANARY), false, "public calls stay public");

    const unknown = await askDocs(index, provider, { query: "quantum chromodynamics pizza", audience: [] });
    assert.equal(unknown.status, "unknown");
    assert.equal(unknown.reason, "no-evidence");
    assert.deepEqual(unknown.citations, []);
  } finally {
    fixture.cleanup();
    rmSync(parent, { recursive: true, force: true });
  }
});
