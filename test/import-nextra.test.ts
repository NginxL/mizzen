import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { accuracyReport } from "../src/import/accuracy.ts";
import { nextraImporter } from "../src/import/nextra/index.ts";
import { buildMappings } from "../src/import/mapping.ts";
import { readImportSource } from "../src/import/source.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/nextra-import/", import.meta.url));

interface Expected {
  readonly navigation: readonly { readonly source: string; readonly sourceUrl: string; readonly destination: string; readonly url: string }[];
  readonly pages: Readonly<Record<string, { readonly destination: string; readonly contents: string }>>;
  readonly assets: readonly (readonly [string, string])[];
  readonly unsupported: readonly { readonly path: string; readonly reason: string }[];
  readonly navigationYaml: string;
}

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A temporary source tree holding `files`. */
function tree(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "import-nextra-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("the fixture imports its pages, assets, and _meta navigation", async () => {
  const expected = fixture<Expected>("expected.json");
  const outcome = await nextraImporter.import(readImportSource(join(DIR, "source")));
  assert.deepEqual(
    Object.fromEntries(outcome.pages.map((page) => [page.source, { destination: page.destination, contents: page.contents }])),
    expected.pages,
  );
  assert.deepEqual(outcome.assets.map((asset) => [asset.source, asset.destination]), expected.assets);
  assert.equal(outcome.navigation?.contents, expected.navigationYaml);
});

test("the destination URL order equals the source URL order the fixture pins", async () => {
  const expected = fixture<Expected>("expected.json");
  const source = readImportSource(join(DIR, "source"));
  const outcome = await nextraImporter.import(source);
  const { mappings } = buildMappings(outcome.files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const bySource = new Map(mappings.map((mapping) => [mapping.source, mapping.url]));
  assert.deepEqual(
    expected.navigation.map((page) => bySource.get(page.source)),
    expected.navigation.map((page) => page.url),
  );
  assert.deepEqual(
    outcome.pages.map((page) => page.source).sort(),
    expected.navigation.map((page) => page.source).sort(),
  );
});

test("the fixture classifies every file outside the pages folder and public as unsupported", async () => {
  const expected = fixture<Expected>("expected.json");
  const outcome = await nextraImporter.import(readImportSource(join(DIR, "source")));
  assert.deepEqual(
    outcome.files.filter((file) => file.kind === "unsupported").map((file) => [file.path, file.reason]),
    expected.unsupported.map((file) => [file.path, file.reason]),
  );
});

test("the navigation nests a folder without an index under its parent _meta title", async () => {
  const outcome = await nextraImporter.import(readImportSource(join(DIR, "source")));
  const main = (parse(outcome.navigation?.contents ?? "") as { main: unknown[] }).main;
  assert.deepEqual(main.map((entry) => (entry as { title: string }).title), ["Overview", "Getting started", "Reference"]);
});

test("a page-adjacent image is an asset and a public file lands at the site root", async () => {
  const outcome = await nextraImporter.import(readImportSource(join(DIR, "source")));
  assert.deepEqual(outcome.assets, [
    { source: "pages/guide/diagram.png", destination: "guide/diagram.png" },
    { source: "public/logo.svg", destination: "logo.svg" },
  ]);
});

test("the accuracy report marks every component page approximate at its component line", async () => {
  const outcome = await nextraImporter.import(readImportSource(join(DIR, "source")));
  const { mappings } = buildMappings(outcome.files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const accuracy = accuracyReport(outcome.pages, mappings, outcome.diagnostics);
  const install = accuracy.files.find((file) => file.source === "pages/guide/install.mdx");
  assert.equal(install?.status, "approximate");
  assert.deepEqual(
    install?.blocks.map((block) => block.line),
    [5, 6, 7, 10],
  );
  assert.equal(accuracy.files.find((file) => file.source === "pages/index.mdx")?.status, "approximate");
  assert.equal(accuracy.files.find((file) => file.source === "pages/reference/api.md")?.status, "full");
});

test("a source without pages is refused and keeps a generated title", async () => {
  const root = tree({ "index.md": "# Home\n", "public/logo.svg": "<svg/>\n" });
  const outcome = await nextraImporter.import(readImportSource(root));
  assert.deepEqual(outcome.pages, []);
  assert.deepEqual(outcome.diagnostics.map((finding) => [finding.id, finding.severity]), [["nextra.pages-missing", "error"]]);
  assert.equal(outcome.config.source, undefined);
  assert.match(outcome.config.contents, /^title: /);
});

test("a page outside pages and a special page keep a reason instead of a destination", async () => {
  const root = tree({
    "pages/index.md": "# Home\n",
    "pages/_document.tsx": "export default 1;\n",
    "pages/api/hello.ts": "export default 1;\n",
    "content/legacy.md": "# Legacy\n",
  });
  const outcome = await nextraImporter.import(readImportSource(root));
  assert.deepEqual(
    outcome.files.filter((file) => file.kind === "unsupported").map((file) => [file.path, file.reason]),
    [
      ["content/legacy.md", "outside the pages folder and the public assets"],
      ["pages/_document.tsx", "a Nextra special file, not a page"],
      ["pages/api/hello.ts", "not a Markdown page or static file"],
    ],
  );
});

test("the same source imports the same bytes in two runs", async () => {
  const source = readImportSource(join(DIR, "source"));
  assert.deepEqual(nextraImporter.import(source), nextraImporter.import(source));
});
