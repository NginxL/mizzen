import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { buildModel } from "../../src/model/build.ts";
import { DEFAULT_TOC, resolveSiteToc, resolveToc } from "../../src/model/toc.ts";

/** A temporary site holding `files`. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "toc-range-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** Builds a site with `config` and a page whose front matter has `frontMatter` extra lines. */
async function build(config: string, frontMatter: string) {
  const root = tree({ "mizzen.yml": `title: Range\n${config}`, "page.md": `---\ntitle: Page\n${frontMatter}---\n## A\n` });
  const { site, diagnostics } = await buildModel(root);
  const page = site.pages.find((candidate) => candidate.source.file === "page.md");
  assert.ok(page, "the page is built");
  return { page, diagnostics, site };
}

test("without any toc key a page lists levels 2 to 3", async () => {
  const { page, diagnostics } = await build("", "");
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(page.toc, { min: 2, max: 3 });
});

test("toc: false in front matter turns the table of contents off", async () => {
  const { page, diagnostics } = await build("", "toc: false\n");
  assert.deepEqual(diagnostics, []);
  assert.equal(page.toc, false);
});

test("a page overrides min, max, or both, over the default", async () => {
  assert.deepEqual((await build("", "toc:\n  max: 4\n")).page.toc, { min: 2, max: 4 });
  assert.deepEqual((await build("", "toc:\n  min: 1\n")).page.toc, { min: 1, max: 3 });
  assert.deepEqual((await build("", "toc: { min: 3, max: 5 }\n")).page.toc, { min: 3, max: 5 });
});

test("toc in mizzen.yml changes the default of every page, and a page still overrides it", async () => {
  const site = await build("toc:\n  min: 2\n  max: 4\n", "");
  assert.deepEqual(site.page.toc, { min: 2, max: 4 });
  assert.deepEqual(site.site.config.toc, { min: 2, max: 4 });
  const over = await build("toc:\n  min: 2\n  max: 4\n", "toc:\n  max: 2\n");
  assert.deepEqual(over.page.toc, { min: 2, max: 2 });
  assert.equal((await build("toc:\n  max: 4\n", "toc: false\n")).page.toc, false);
});

test("a page with a bad toc value keeps the site default and reports toc.range at the key", async () => {
  for (const bad of ["toc:\n  max: 9\n", "toc:\n  min: 0\n", "toc: { min: 4, max: 2 }\n", "toc: true\n", "toc: 3\n"]) {
    const { page, diagnostics } = await build("", bad);
    assert.deepEqual(page.toc, { min: 2, max: 3 }, bad);
    const found = diagnostics.filter((d) => d.id === "toc.range");
    assert.equal(found.length, 1, bad);
    assert.equal(found[0]!.severity, "error");
    assert.equal(found[0]!.pos!.file, "page.md");
    assert.equal(found[0]!.pos!.line, 3, bad);
  }
});

test("a bad toc in mizzen.yml is a toc.range error at the key and the default stays 2 to 3", async () => {
  for (const bad of ["toc:\n  max: 7\n", "toc:\n  min: 5\n  max: 3\n"]) {
    const { page, diagnostics } = await build(bad, "");
    assert.deepEqual(page.toc, { min: 2, max: 3 }, bad);
    const found = diagnostics.filter((d) => d.id === "toc.range");
    assert.equal(found.length, 1, bad);
    assert.equal(found[0]!.pos!.file, "mizzen.yml");
  }
});

test("generated pages take the site range and the shared default is the same frozen object", async () => {
  const { site } = await build("toc:\n  max: 5\n", "");
  for (const page of site.pages) {
    assert.ok(page.toc !== undefined, page.source.file);
    assert.ok(page.toc === false || page.toc.max === 5 || page.source.file === "page.md");
  }
  assert.ok(Object.isFrozen(DEFAULT_TOC));
  assert.equal(resolveSiteToc(undefined).toc, DEFAULT_TOC);
  assert.equal(resolveToc(undefined, undefined).toc, DEFAULT_TOC);
  assert.deepEqual(resolveToc({ min: 3 }, { max: 6 }).toc, { min: 3, max: 6 });
});
