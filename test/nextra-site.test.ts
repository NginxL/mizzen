import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { convertNextraPage, readNextraSiteOf } from "../src/import/nextra/site.ts";
import type { NextraSiteFile } from "../src/contracts/index.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/nextra-import/", import.meta.url));

interface Expected {
  readonly version: number;
  readonly format: string;
  readonly pagesRoot: string;
  readonly navigation: readonly unknown[];
  readonly folders: readonly unknown[];
  readonly components: readonly unknown[];
  readonly diagnostics: readonly { readonly id: string; readonly severity: string; readonly file: string; readonly line: number; readonly message: string }[];
  readonly pages: Readonly<Record<string, { readonly destination: string; readonly contents: string }>>;
}

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** Reads the checked-in fixture's pages and meta files the way the importer hands them to the reader. */
function fixtureFiles(): NextraSiteFile[] {
  const files = ["pages/_meta.json", "pages/index.mdx", "pages/guide/_meta.json", "pages/guide/index.mdx",
    "pages/guide/install.mdx", "pages/guide/deploy.mdx", "pages/reference/_meta.json", "pages/reference/api.md",
    "pages/reference/legacy.mdx", "pages/reference/changelog.md"];
  return files.map((path) => ({ path, text: readFileSync(join(DIR, "source", path), "utf8") }));
}

/** A `pages/` tree from literal files. */
function site(files: Readonly<Record<string, string>>) {
  return readNextraSiteOf(Object.entries(files).map(([path, text]) => ({ path, text })));
}

test("the fixture reads its pages in _meta order with the source and destination URL of each", () => {
  const expected = fixture<Expected>("expected.json");
  const result = readNextraSiteOf(fixtureFiles());
  assert.ok(result.site !== undefined);
  assert.equal(result.site.version, expected.version);
  assert.equal(result.site.format, expected.format);
  assert.equal(result.site.pagesRoot, expected.pagesRoot);
  assert.deepEqual(result.site.navigation, expected.navigation);
  assert.deepEqual(result.site.folders, expected.folders);
});

test("the fixture distinguishes converted, common, and custom components at their lines", () => {
  const expected = fixture<Expected>("expected.json");
  const result = readNextraSiteOf(fixtureFiles());
  assert.deepEqual(result.site?.components, expected.components);
  const states = new Map((result.site?.components ?? []).map((component) => [component.name, component.state]));
  assert.equal(states.get("Callout"), "converted");
  assert.equal(states.get("Tabs"), "common");
  assert.equal(states.get("Hero"), "custom");
});

test("the fixture reports every unsupported _meta key at its line", () => {
  const expected = fixture<Expected>("expected.json");
  const result = readNextraSiteOf(fixtureFiles());
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.file, finding.pos?.line, finding.message]),
    expected.diagnostics.map((finding) => [finding.id, finding.severity, finding.file, finding.line, finding.message]),
  );
});

test("a standalone callout becomes a directive, an import is removed, and the front matter stays", () => {
  const expected = fixture<Expected>("expected.json");
  assert.equal(
    convertNextraPage(fixtureFiles().find((file) => file.path === "pages/index.mdx")!.text),
    expected.pages["pages/index.mdx"]?.contents,
  );
  const converted = convertNextraPage('---\ntitle: A\n---\nimport X from "nextra/components";\n\n<Callout type="error">\nStop.\n</Callout>\n');
  assert.equal(converted, '---\ntitle: A\n---\n\n:::danger\nStop.\n:::\n');
});

test("an inline or self-closing callout is left as written and reported", () => {
  const result = site({ "pages/index.md": "# Home\n\n<Callout>One line.</Callout>\n\n<Callout />\n" });
  assert.deepEqual(
    result.site?.components.map((component) => [component.name, component.line, component.state]),
    [["Callout", 3, "common"], ["Callout", 5, "common"]],
  );
  assert.match(convertNextraPage("# Home\n\n<Callout>One line.</Callout>\n"), /<Callout>One line\.<\/Callout>/);
});

test("an MDX expression and an ESM export are reported, but not inside a fence or front matter", () => {
  const result = site({
    "pages/index.mdx": '---\ntitle: {Braces}\n---\n\n# Home\n\n```tsx\n{inFence}\n```\n\nexport const metadata = { title: "A" };\n\nValue {value}.\n',
  });
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.pos?.line]),
    [["nextra.export", 11], ["nextra.expression", 13]],
  );
});

test("a meta file orders its children and lists the rest by code point", () => {
  const result = site({
    "pages/_meta.json": '{ "zeta": "Zeta", "alpha": "Alpha" }',
    "pages/alpha.md": "# Alpha\n",
    "pages/zeta.md": "# Zeta\n",
    "pages/beta.md": "# Beta\n",
    "pages/_meta.md": "# Hidden\n",
  });
  assert.deepEqual(
    result.site?.navigation.map((page) => [page.source, page.title]),
    [["pages/zeta.md", "Zeta"], ["pages/alpha.md", "Alpha"], ["pages/beta.md", "Beta"]],
  );
});

test("a page without a _meta title falls back to its heading and then its name", () => {
  const result = site({
    "pages/_meta.json": '{ "guide": "Guide" }',
    "pages/guide/_meta.json": '{ "setup": "Set up" }',
    "pages/guide/setup.mdx": "No heading here.\n",
    "pages/no-heading_page.md": "No heading here.\n",
  });
  assert.deepEqual(
    result.site?.navigation.map((page) => [page.destination, page.title]),
    [["guide/setup.md", "Set up"], ["no-heading_page.md", "no heading page"]],
  );
});

test("a broken or non-object meta file is refused at the line JSON names", () => {
  const broken = site({ "pages/_meta.json": '{\n  "a": "b",\n  "bad"\n}\n', "pages/index.md": "# Home\n" });
  assert.deepEqual(
    broken.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]),
    [["nextra.meta", "error", 4]],
  );
  const list = site({ "pages/_meta.json": "[]\n", "pages/index.md": "# Home\n" });
  assert.deepEqual(list.diagnostics.map((finding) => [finding.id, finding.pos?.line]), [["nextra.meta", 1]]);
  assert.deepEqual(list.site?.navigation.map((page) => page.source), ["pages/index.md"]);
});

test("a meta key that names no page and a value that is not a title are reported", () => {
  const result = site({
    "pages/_meta.json": '{ "gone": "Gone", "count": 3, "shown": { "title": "Shown", "display": "hidden" } }',
    "pages/shown.md": "# Shown\n",
  });
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.pos?.line]),
    [["nextra.meta-key", 1], ["nextra.meta-key", 1], ["nextra.meta-missing", 1], ["nextra.meta-missing", 1]],
  );
  assert.equal(result.site?.navigation[0]?.title, "Shown");
});

test("a source without a Markdown page under pages is refused", () => {
  const result = site({ "pages/_meta.json": "{}\n", "index.md": "# Home\n" });
  assert.equal(result.site, undefined);
  assert.deepEqual(result.diagnostics.map((finding) => [finding.id, finding.severity]), [["nextra.pages-missing", "error"]]);
});

test("two runs read the same page order and components", () => {
  assert.deepEqual(readNextraSiteOf(fixtureFiles()), readNextraSiteOf(fixtureFiles()));
});
