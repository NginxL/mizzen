/**
 * The Jekyll import contract, frozen against the fixture the importer and the installed case read. The fixture is an
 * ordinary Jekyll source under `source/`: a config names one output collection with a custom permalink, pages keep
 * their `.html` URLs, a post uses the date style, a local image is copied, and a plugin page carries Liquid tags.
 *
 * Nothing here calls the importer. The checked-in `expected.json` is the result it must produce: the mapping of every
 * input file, the URLs the source answered at, the project title, and the positioned diagnostics for the plugin,
 * front matter, and Liquid cases. `test/import-jekyll/migration.test.ts` compares the importer against the same
 * document.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JEKYLL_IMPORT_FORMAT, JEKYLL_IMPORT_VERSION } from "../src/import/jekyll/contract.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/jekyll-import/", import.meta.url));
const SOURCE = join(FIXTURE, "source");

interface ExpectedFile {
  readonly source: string;
  readonly kind: "content" | "config" | "asset" | "unsupported";
  readonly destination?: string;
  readonly url?: string;
  readonly reason?: string;
}

interface Expected {
  readonly version: number;
  readonly format: string;
  readonly config: string;
  readonly files: readonly ExpectedFile[];
  readonly diagnostics: readonly {
    readonly id: string;
    readonly severity: "error" | "warning";
    readonly message: string;
    readonly pos: { readonly file: string; readonly line: number; readonly column: number; readonly endLine: number; readonly endColumn: number };
  }[];
}

/** The fixture's checked-in expected result. */
const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as Expected;

/** One source file as text. */
function read(path: string): string {
  return readFileSync(join(SOURCE, path), "utf8");
}

/** Every line of one source file, 1-based for comparison with a span. */
function lines(path: string): string[] {
  return read(path).split(/\r?\n/u);
}

test("the fixture names the Jekyll import contract version and format", () => {
  assert.equal(JEKYLL_IMPORT_VERSION, 1);
  assert.equal(EXPECTED.version, JEKYLL_IMPORT_VERSION);
  assert.equal(EXPECTED.format, JEKYLL_IMPORT_FORMAT);
  assert.equal(EXPECTED.config, "title: Beacon Handbook\ndescription: How the Beacon team writes documentation.\n");
});

test("every expected mapping names a source file and a destination inside the generated project", () => {
  const sources = EXPECTED.files.map((file) => file.source);
  assert.deepEqual(sources, [...sources].sort(), "the mapping is in code-point order");
  assert.equal(new Set(sources).size, sources.length, "every input file has one mapping");
  for (const file of EXPECTED.files) {
    assert.ok(existsSync(join(SOURCE, file.source)), `${file.source} exists`);
    assert.ok(statSync(join(SOURCE, file.source)).isFile(), `${file.source} is a file`);
    assert.ok(!file.source.startsWith("/") && !file.source.split("/").includes(".."), `${file.source} is relative`);
    if (file.kind === "unsupported") {
      assert.equal(file.destination, undefined, `${file.source} has no destination`);
      assert.ok((file.reason ?? "") !== "", `${file.source} says why it has none`);
    } else {
      assert.ok((file.destination ?? "").split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."));
      if (file.kind === "config") assert.equal(file.url, undefined, "the config has no URL");
      else assert.ok((file.url ?? "").startsWith("/"), `${file.source} has a site-root URL`);
    }
    if (file.kind === "content") assert.match(file.destination ?? "", /\.md$/u);
  }
});

test("the fixture keeps the Jekyll URLs for pages, posts, and the custom collection", () => {
  assert.deepEqual(
    EXPECTED.files.filter((file) => file.kind === "content").map((file) => [file.source, file.url]),
    [
      ["_field-notes/first-note.md", "/notes/first-note/"],
      ["_posts/2026-01-15-launch.md", "/releases/2026/01/15/launch.html"],
      ["about.md", "/about/"],
      ["guide/setup.md", "/guide/setup.html"],
      ["index.md", "/"],
      ["plugin-page.md", "/plugin-page.html"],
    ],
  );
  assert.match(read("_config.yml"), /^\s+permalink: \/notes\/:path\/$/mu);
  assert.match(read("about.md"), /^permalink: \/about\/$/mu);
});

test("each unsupported item is reported at its own span", () => {
  assert.deepEqual(
    EXPECTED.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos.file, finding.pos.line]),
    [
      ["import-jekyll.plugin", "warning", "_config.yml", 9],
      ["import-jekyll.front-matter", "warning", "guide/setup.md", 3],
      ["import-jekyll.liquid", "warning", "plugin-page.md", 6],
      ["import-jekyll.liquid", "warning", "plugin-page.md", 8],
    ],
  );
  for (const finding of EXPECTED.diagnostics) {
    const body = lines(finding.pos.file);
    assert.equal(body[finding.pos.line - 1]?.length, finding.pos.endColumn, `${finding.pos.file}:${finding.pos.line} spans its line`);
    assert.equal(body[finding.pos.endLine - 1], body[finding.pos.line - 1], "a finding stays on one line");
  }
  assert.equal(lines("guide/setup.md")[2], "layout: page", "the unsupported key is checked in");
  assert.match(read("plugin-page.md"), /^\{% include notice\.md %\}$/mu, "the unsupported tag is still checked in");
});

test("the fixture copies one image unchanged and the README records the inventory", () => {
  assert.match(read("assets/orbit.svg"), /^<svg\b/u);
  assert.match(read("_layouts/default.html"), /\{\{ content \}\}/u);
  const readme = readFileSync(join(FIXTURE, "README.md"), "utf8");
  assert.match(readme, /^# Jekyll import fixture$/mu);
  assert.match(readme, /https:\/\/jekyllrb\.com\/docs\//u);
  assert.match(read("_config.yml"), /^title: Beacon Handbook$/mu);
  assert.match(read("_config.yml"), /^  - jekyll-feed$/mu);
});
