import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runImport, type ImportIo } from "../../src/cli/import.ts";
import { accuracyReport } from "../../src/import/accuracy.ts";
import { coverageReport } from "../../src/import/coverage.ts";
import { generateProject } from "../../src/import/generate.ts";
import { inventoryOf } from "../../src/import/inventory.ts";
import { rewriteLinks } from "../../src/import/links.ts";
import { buildMappings } from "../../src/import/mapping.ts";
import { jekyllImporter } from "../../src/import/jekyll/index.ts";
import { readImportSource } from "../../src/import/source.ts";
import { build } from "../../src/pipeline/build.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/jekyll-import/", import.meta.url));
const SOURCE = join(FIXTURE, "source");
const THEME = fileURLToPath(new URL("../../../lateen", import.meta.url));
const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly config: string;
  readonly files: readonly unknown[];
  readonly diagnostics: readonly unknown[];
};

/** Runs the shared import stages over one source folder. */
async function pipeline(root = SOURCE) {
  const source = readImportSource(root);
  const outcome = await jekyllImporter.import(source);
  const { files } = inventoryOf(source.files, outcome.files);
  const { mappings, diagnostics } = buildMappings(files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const links = rewriteLinks(outcome.pages, mappings, { ...(outcome.base === undefined ? {} : { base: outcome.base }) });
  const found = [...outcome.diagnostics, ...diagnostics, ...links.diagnostics];
  return {
    source,
    outcome,
    mappings,
    diagnostics: found,
    accuracy: accuracyReport(links.pages, mappings, found),
    coverage: coverageReport(links.pages, mappings, links.counts),
    links,
  };
}

/** A temporary source tree holding `files`. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "import-jekyll-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** A temporary empty folder inside `root`. */
function folder(root: string, name: string): string {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  return path;
}

function capture(): { logs: string[]; errors: string[]; io: ImportIo } {
  const logs: string[] = [];
  const errors: string[] = [];
  return { logs, errors, io: { log: (message) => logs.push(message), error: (message) => errors.push(message) } };
}

test("the fixture maps, writes its config, and reports exactly as the checked-in result", async () => {
  const result = await pipeline();
  assert.equal(result.outcome.config.contents, EXPECTED.config);
  assert.deepEqual(result.mappings, EXPECTED.files);
  assert.deepEqual(result.diagnostics, EXPECTED.diagnostics);
  assert.deepEqual(
    result.outcome.pages.map((page) => [page.source, page.url]),
    [
      ["_field-notes/first-note.md", "/notes/first-note/"],
      ["_posts/2026-01-15-launch.md", "/releases/2026/01/15/launch.html"],
      ["about.md", "/about/"],
      ["guide/setup.md", "/guide/setup.html"],
      ["index.md", "/"],
      ["plugin-page.md", "/plugin-page.html"],
    ],
  );
});

test("the fixture is approximate where a person must act and full everywhere else", async () => {
  const result = await pipeline();
  assert.equal(result.accuracy.files.find((file) => file.source === "guide/setup.md")?.status, "approximate");
  assert.equal(result.accuracy.files.find((file) => file.source === "plugin-page.md")?.status, "approximate");
  assert.equal(result.accuracy.files.find((file) => file.source === "_layouts/default.html")?.status, "manual");
  assert.equal(result.accuracy.files.find((file) => file.source === "_config.yml")?.status, "approximate");
  assert.equal(result.accuracy.files.find((file) => file.source === "_posts/2026-01-15-launch.md")?.status, "full");
  assert.equal(result.coverage.totals.after.assets, 1);
  assert.equal(result.links.diagnostics.length, 0);
});

test("the fixture's relative page link becomes its exact URL, and its root links stay as written", async () => {
  const result = await pipeline();
  const index = result.links.pages.find((page) => page.source === "index.md");
  assert.match(index?.contents ?? "", /\[setup\]\(\/guide\/setup\.html\)/u);
  assert.match(index?.contents ?? "", /\[launch note\]\(\/releases\/2026\/01\/15\/launch\.html\)/u);
  assert.match(index?.contents ?? "", /!\[Orbit logo\]\(\/assets\/orbit\.svg\)/u);
});

test("two imports of the fixture write byte-identical projects", async () => {
  const parent = mkdtempSync(join(tmpdir(), "import-jekyll-determinism-"));
  try {
    const written: string[][] = [];
    for (const name of ["one", "two"]) {
      const destination = folder(parent, name);
      const source = readImportSource(SOURCE);
      const outcome = await jekyllImporter.import(source);
      const { files } = inventoryOf(source.files, outcome.files);
      const { mappings } = buildMappings(files, outcome.pages, outcome.assets, outcome.config);
      const links = rewriteLinks(outcome.pages, mappings);
      const generated = generateProject({
        source,
        destination,
        mappings,
        pages: links.pages,
        assets: outcome.assets,
        config: outcome.config,
      });
      assert.deepEqual(generated.diagnostics, []);
      written.push(generated.files.map((path) => `${path}\n${readFileSync(join(destination, path), "utf8")}`));
    }
    assert.deepEqual(written[0], written[1]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("the command previews the fixture and writes a project that builds every Jekyll URL", async () => {
  const parent = mkdtempSync(join(tmpdir(), "import-jekyll-build-"));
  try {
    const preview = capture();
    assert.equal(await runImport("jekyll", SOURCE, preview.io), 0);
    assert.deepEqual(preview.errors, []);
    const report = preview.logs.join("\n");
    assert.match(report, /^jekyll import of .* \(preview; nothing is written\)$/mu);
    assert.match(report, /^ {2}guide\/setup\.md:3:1 {2}import-jekyll\.front-matter {2}/mu);
    assert.match(report, /^ {2}plugin-page\.md:6:1 {2}import-jekyll\.liquid {2}/mu);
    assert.match(report, /^ {2}_config\.yml -> mizzen\.yml {2}\(merged into mizzen\.yml\)$/mu);
    assert.match(report, /^9 files: 6 content, 1 config, 1 asset, 1 unsupported\.$/mu);
    assert.match(report, /^4 manual items, 0 errors\.$/mu);

    const out = join(parent, "project");
    const site = join(parent, "site");
    const generate = capture();
    assert.equal(await runImport("jekyll", SOURCE, generate.io, out), 0);
    assert.deepEqual(generate.errors, []);
    for (const path of ["about.md", "posts/2026-01-15-launch.md", "field-notes/first-note.md", "assets/orbit.svg", "mizzen.yml"]) {
      assert.ok(existsSync(join(out, path)), path);
    }
    assert.match(readFileSync(join(out, "guide/setup.md"), "utf8"), /^permalink: "\/guide\/setup\.html"$/mu);

    const result = await build({ root: out, out: site, themeRoot: THEME, defaultLayout: "doc" });
    assert.deepEqual(result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"), []);
    assert.deepEqual(result.diagnostics.filter((diagnostic) => diagnostic.id === "link.missing-page"), []);
    for (const path of [
      "index.html",
      "about/index.html",
      "guide/setup.html",
      "plugin-page.html",
      "releases/2026/01/15/launch.html",
      "notes/first-note/index.html",
      "assets/orbit.svg",
    ]) {
      assert.ok(existsSync(join(site, path)), path);
    }
    assert.match(readFileSync(join(site, "index.html"), "utf8"), /href="\/guide\/setup\.html"/u);
    assert.match(readFileSync(join(site, "notes/first-note/index.html"), "utf8"), /A note collected by the field team\./u);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("baseurl, pretty URLs, languages, and metadata reach the generated project and its links", async () => {
  const root = tree({
    "_config.yml": [
      "title: Orbit",
      "description: Orbit documentation",
      "lang: fa",
      "url: https://example.com",
      "baseurl: /docs/",
      "permalink: pretty",
      "theme: minima",
      "defaults:",
      "  - scope:",
      "      path: ''",
      "    values:",
      "      layout: page",
      "plugins:",
      "  - jekyll-sitemap",
      "",
    ].join("\n"),
    "index.md": "---\ntitle: Home\n---\n# Home\n\n[Setup](guide/setup.md)\n",
    "guide/setup.md": "---\ntitle: Setup\n---\n# Setup\n",
    "notes.txt": "served\n",
    "data.json": "{}\n",
  });
  try {
    const result = await pipeline(root);
    assert.equal(result.outcome.base, "/docs");
    assert.deepEqual(result.outcome.config.contents, [
      "title: Orbit",
      "description: Orbit documentation",
      "base: /docs",
      "lang: fa",
      "url: https://example.com",
      "",
    ].join("\n"));
    assert.deepEqual(
      result.mappings.filter((mapping) => mapping.kind === "content").map((mapping) => [mapping.source, mapping.url]),
      [
        ["guide/setup.md", "/docs/guide/setup/"],
        ["index.md", "/docs/"],
      ],
    );
    assert.match(result.links.pages.find((page) => page.source === "index.md")?.contents ?? "", /\[Setup\]\(\/docs\/guide\/setup\/\)/u);
    assert.deepEqual(
      result.diagnostics.map((finding) => [finding.id, finding.pos?.file, finding.pos?.line]),
      [
        ["import-jekyll.theme", "_config.yml", 7],
        ["import-jekyll.defaults", "_config.yml", 9],
        ["import-jekyll.plugin", "_config.yml", 14],
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a collection that does not output, an undeclared one, and special folders are reported, not read", async () => {
  const root = tree({
    "_config.yml": "title: Collections\ncollections:\n  notes:\n    output: false\n  guides:\n    output: true\n    permalink: /g/:path/\n",
    "index.md": "# Home\n",
    "_notes/hidden.md": "# Hidden\n",
    "_guides/intro.md": "---\ntitle: Intro\n---\n# Intro\n",
    "_other/loose.md": "# Loose\n",
    "_layouts/default.html": "<html>{{ content }}</html>\n",
    "_site/index.html": "<html></html>\n",
    "vendor/lib.js": "code\n",
    "page.html": "<html>page</html>\n",
    "notes.txt": "served\n",
  });
  try {
    const result = await pipeline(root);
    const reasons = new Map(result.outcome.files.map((file) => [file.path, file.reason]));
    assert.equal(reasons.get("_notes/hidden.md"), "collection `notes` does not output pages");
    assert.equal(reasons.get("_other/loose.md"), "collection `other` is not declared in _config.yml");
    assert.equal(reasons.get("_layouts/default.html"), "Jekyll layout; the destination theme's layouts replace it");
    assert.equal(reasons.get("_site/index.html"), "inside a generated or vendored folder, which the import never reads");
    assert.equal(reasons.get("vendor/lib.js"), "inside a generated or vendored folder, which the import never reads");
    assert.equal(reasons.get("page.html"), "HTML page; convert it to Markdown by hand");
    assert.equal(result.mappings.find((mapping) => mapping.source === "_guides/intro.md")?.url, "/g/intro/");
    assert.equal(result.mappings.find((mapping) => mapping.source === "notes.txt")?.kind, "asset");
    assert.deepEqual(result.diagnostics, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing config, invalid YAML, and an unknown permalink are errors, not guesses", async () => {
  const missing = tree({ "index.md": "# Home\n" });
  const invalid = tree({ "_config.yml": "title: [\n", "index.md": "# Home\n" });
  const badPermalink = tree({
    "_config.yml": "title: Broken\n",
    "index.md": "---\ntitle: Home\npermalink: /:unknown/\n---\n# Home\n",
  });
  const badDate = tree({
    "_config.yml": "title: Broken\npermalink: date\n",
    "_posts/no-date.md": "---\ntitle: No date\n---\n# No date\n",
  });
  try {
    const absent = await pipeline(missing);
    assert.deepEqual(absent.diagnostics.map((finding) => [finding.id, finding.severity]), [["import-jekyll.config-invalid", "error"]]);
    assert.deepEqual(absent.outcome.pages, []);
    assert.equal(absent.mappings.find((mapping) => mapping.source === "index.md")?.reason, "the importer did not classify this file");

    const unreadable = await pipeline(invalid);
    assert.deepEqual(
      unreadable.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.file, finding.pos?.line]),
      [["import-jekyll.config-invalid", "error", "_config.yml", 2]],
    );

    const template = await pipeline(badPermalink);
    const permalink = template.diagnostics.find((finding) => finding.id === "import-jekyll.permalink");
    assert.equal(permalink?.severity, "error");
    assert.equal(permalink?.pos?.file, "index.md");
    assert.equal(permalink?.pos?.line, 3);
    assert.match(permalink?.message ?? "", /`:unknown` is not a Jekyll permalink placeholder/u);
    assert.equal(template.mappings.find((mapping) => mapping.source === "index.md")?.destination, undefined);

    const undated = await pipeline(badDate);
    const date = undated.diagnostics.find((finding) => finding.id === "import-jekyll.permalink");
    assert.equal(date?.pos?.file, "_config.yml");
    assert.equal(date?.pos?.line, 2);
    assert.match(date?.message ?? "", /needs a date/u);
  } finally {
    rmSync(missing, { recursive: true, force: true });
    rmSync(invalid, { recursive: true, force: true });
    rmSync(badPermalink, { recursive: true, force: true });
    rmSync(badDate, { recursive: true, force: true });
  }
});
