import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { accuracyReport } from "../src/import/accuracy.ts";
import { hugoImporter } from "../src/import/hugo/index.ts";
import { rewriteLinks } from "../src/import/links.ts";
import { buildMappings } from "../src/import/mapping.ts";
import { readImportSource } from "../src/import/source.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/hugo-import/", import.meta.url));

interface Expected {
  readonly configDiagnostics: readonly { readonly id: string; readonly line: number }[];
  readonly pages: Readonly<Record<string, { readonly destination: string; readonly contents: string }>>;
  readonly assets: readonly (readonly [string, string])[];
  readonly unsupported: readonly (readonly [string, string])[];
  readonly diagnostics: readonly { readonly id: string; readonly severity: string; readonly file: string; readonly line: number }[];
  readonly rewritten: Readonly<Record<string, string>>;
}

function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A temporary source tree holding `files`. */
function tree(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "import-hugo-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("the fixture imports its pages, bundle and static assets, and unsupported files", async () => {
  const expected = fixture<Expected>("expected.json");
  const outcome = await hugoImporter.import(readImportSource(join(DIR, "source")));

  assert.deepEqual(
    Object.fromEntries(outcome.pages.map((page) => [page.source, { destination: page.destination, contents: page.contents }])),
    Object.fromEntries(Object.entries(expected.pages).map(([source, page]) => [source, { destination: page.destination, contents: page.contents }])),
  );
  assert.deepEqual(outcome.assets.map((asset) => [asset.source, asset.destination]), expected.assets);
  assert.deepEqual(
    outcome.files.filter((file) => file.kind === "unsupported").map((file) => [file.path, file.reason]),
    expected.unsupported,
  );
  assert.deepEqual(
    outcome.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.file, finding.pos?.line]),
    expected.diagnostics.map((finding) => [finding.id, finding.severity, finding.file, finding.line]),
  );
  assert.equal(outcome.base, "/handbook");
  assert.equal(outcome.contentRoot, "content/");
  assert.equal(outcome.config.source, "hugo.toml");
  assert.equal(outcome.config.contents, 'title: "Hugo Handbook"\nbase: "/handbook"\n');
  assert.equal(outcome.urls, undefined);
});

test("the same source imports the same bytes in two runs", async () => {
  const source = readImportSource(join(DIR, "source"));
  assert.deepEqual(await hugoImporter.import(source), await hugoImporter.import(source));
});

test("the accuracy report keeps every unsupported setting and shortcode, and every skipped file as manual", async () => {
  const source = readImportSource(join(DIR, "source"));
  const outcome = await hugoImporter.import(source);
  const { mappings } = buildMappings(outcome.files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const accuracy = accuracyReport(outcome.pages, mappings, outcome.diagnostics);

  assert.deepEqual(accuracy.counts.files, { full: 5, approximate: 3, manual: 4 });
  assert.deepEqual(
    accuracy.files.filter((file) => file.status === "manual").map((file) => file.source),
    ["README.md", "assets/css/custom.css", "layouts/single.html", "themes/docs/theme.toml"],
  );
  const config = accuracy.files.find((file) => file.source === "hugo.toml");
  assert.equal(config?.status, "approximate");
  assert.deepEqual(
    config?.blocks.map((block) => [block.line, block.status]),
    [
      [3, "approximate"],
      [6, "approximate"],
      [8, "approximate"],
      [12, "approximate"],
      [15, "approximate"],
    ],
  );
  const setup = accuracy.files.find((file) => file.source === "content/guide/setup.md");
  assert.deepEqual(
    setup?.blocks.map((block) => [block.line, block.status]),
    [
      [3, "approximate"],
      [9, "approximate"],
      [11, "approximate"],
      [17, "approximate"],
    ],
  );
});

test("the pinned rewritten pages carry the base and the copied bundle image", async () => {
  const expected = fixture<Expected>("expected.json");
  const source = readImportSource(join(DIR, "source"));
  const outcome = await hugoImporter.import(source);
  const { mappings } = buildMappings(outcome.files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const links = rewriteLinks(outcome.pages, mappings, { base: outcome.base!, contentRoot: outcome.contentRoot! });

  assert.deepEqual(Object.fromEntries(links.pages.map((page) => [page.source, page.contents])), expected.rewritten);
  assert.deepEqual(links.diagnostics, []);
  assert.deepEqual(links.counts, [
    { source: "content/_index.md", links: 1, rewritten: 1 },
    { source: "content/guide/index.md", links: 0, rewritten: 0 },
    { source: "content/guide/setup.md", links: 2, rewritten: 2 },
    { source: "content/posts/first.md", links: 0, rewritten: 0 },
  ]);
});

test("a source with no Hugo configuration is an error", async () => {
  const outcome = await hugoImporter.import(readImportSource(tree({ "content/index.md": "# Home\n" })));
  assert.deepEqual(outcome.diagnostics.map((finding) => [finding.id, finding.severity]), [["hugo.config-missing", "error"]]);
  assert.deepEqual(outcome.files, []);
  assert.deepEqual(outcome.pages, []);
  assert.equal(outcome.config.source, undefined);
  assert.match(outcome.config.contents, /^title: /);
});

test("a configuration the import cannot read imports no page", async () => {
  const root = tree({ "hugo.toml": "title = \n", "content/index.md": "# Home\n" });
  const outcome = await hugoImporter.import(readImportSource(root));
  assert.deepEqual(outcome.files, [{ path: "hugo.toml", kind: "config" }]);
  assert.deepEqual(outcome.pages, []);
  assert.deepEqual(outcome.diagnostics.map((finding) => [finding.id, finding.severity]), [["hugo.config", "error"]]);
  assert.equal(outcome.config.source, undefined);
});

test("a content folder the source does not hold is an error at its setting", async () => {
  const root = tree({ "hugo.toml": 'contentDir = "pages"\n', "content/index.md": "# Home\n" });
  const outcome = await hugoImporter.import(readImportSource(root));
  assert.deepEqual(outcome.pages, []);
  assert.deepEqual(
    outcome.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]),
    [["hugo.directory", "error", 1]],
  );
});

test("a config.yaml reads without a base, a custom static folder, and the folder name as the title", async () => {
  const root = mkdtempSync(join(tmpdir(), "import-hugo-config-"));
  mkdirSync(join(root, "content"), { recursive: true });
  mkdirSync(join(root, "public"), { recursive: true });
  writeFileSync(join(root, "config.yaml"), "baseURL: https://example.com\nstaticDir: public\n");
  writeFileSync(join(root, "content/index.md"), "# Home\n");
  writeFileSync(join(root, "public/site.css"), "body {}\n");

  const outcome = await hugoImporter.import(readImportSource(root));
  assert.deepEqual(outcome.diagnostics, []);
  assert.equal(outcome.base, undefined);
  assert.equal(outcome.contentRoot, "content/");
  assert.deepEqual(outcome.assets.map((asset) => [asset.source, asset.destination]), [["public/site.css", "site.css"]]);
  assert.equal(outcome.config.source, "config.yaml");
  assert.equal(outcome.config.contents, `title: ${JSON.stringify(root.slice(root.lastIndexOf("/") + 1))}\n`);
});

test("hugo.toml wins over config.toml, and a file under content that is not a page is unsupported", async () => {
  const root = tree({
    "hugo.toml": 'title = "Hugo"\n',
    "config.toml": 'title = "Other"\n',
    "content/index.md": "# Home\n",
    "content/notes.txt": "notes\n",
  });
  const outcome = await hugoImporter.import(readImportSource(root));
  assert.equal(outcome.config.source, "hugo.toml");
  assert.match(outcome.config.contents, /Hugo/);
  assert.deepEqual(outcome.files.filter((file) => file.kind === "unsupported").map((file) => [file.path, file.reason]), [
    ["config.toml", "a second Hugo configuration file; the import reads `hugo.toml`"],
    ["content/notes.txt", "not a Markdown page or a static file inside the content folder"],
  ]);
});

test("a page whose front matter is broken keeps its bytes and carries the error", async () => {
  const root = tree({ "hugo.toml": 'title = "Hugo"\n', "content/broken.md": "---\ntitle: [\n---\n# Broken\n" });
  const outcome = await hugoImporter.import(readImportSource(root));
  assert.deepEqual(outcome.pages.map((page) => [page.source, page.destination, page.contents]), [
    ["content/broken.md", "broken.md", "---\ntitle: [\n---\n# Broken\n"],
  ]);
  assert.deepEqual(outcome.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]), [
    ["hugo.front-matter", "error", 2],
  ]);
});
