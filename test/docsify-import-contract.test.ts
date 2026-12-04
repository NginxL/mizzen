/**
 * The Docsify import contract, frozen against the fixture the importer and the installed case read. The fixture is an
 * ordinary Docsify source under `source/`: `index.html` names the homepage, sidebar, cover, navbar, aliases, and
 * plugins; pages keep their route; the sidebar and navbar become navigation; the cover is merged above the home page.
 *
 * Nothing here calls the importer. The checked-in `expected.json` is the result it must produce: the generated config,
 * the navigation lists, the mapping of every input file, and the positioned diagnostics for plugins, aliases, Vue,
 * directives, the cover, and missing routes. `test/import-docsify/migration.test.ts` compares the importer against the
 * same document.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DOCSIFY_IMPORT_FORMAT, DOCSIFY_IMPORT_VERSION } from "../src/import/docsify/contract.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/docsify-import/", import.meta.url));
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
  readonly navigation: { readonly source: string; readonly lists: Readonly<Record<string, readonly unknown[]>> };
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

test("the fixture names the Docsify import contract version and format", () => {
  assert.equal(DOCSIFY_IMPORT_VERSION, 1);
  assert.equal(EXPECTED.version, DOCSIFY_IMPORT_VERSION);
  assert.equal(EXPECTED.format, DOCSIFY_IMPORT_FORMAT);
  assert.equal(EXPECTED.config, "title: Orbit Handbook\nredirects:\n  /start: /guide/install/\n");
});

test("the fixture keeps its Docsify routes as static pages", () => {
  assert.deepEqual(
    EXPECTED.files.filter((file) => file.kind === "content").map((file) => [file.source, file.destination, file.url]),
    [
      ["README.md", "index.md", "/"],
      ["guide/README.md", "guide/index.md", "/guide/"],
      ["guide/advanced.md", "guide/advanced.md", "/guide/advanced/"],
      ["guide/install.md", "guide/install.md", "/guide/install/"],
    ],
  );
  assert.deepEqual(
    EXPECTED.files.filter((file) => file.kind === "unsupported").map((file) => [file.source, file.reason]),
    [
      ["_coverpage.md", "merged above the home page"],
      ["_navbar.md", "merged into _data/navigation.yml"],
      ["_sidebar.md", "merged into _data/navigation.yml"],
      ["guide/_sidebar.md", "a folder-level Docsify sidebar; a person must merge it"],
      ["legacy.html", "HTML page; convert it to Markdown by hand"],
    ],
  );
});

test("the fixture generates the docs and main navigation in source order", () => {
  assert.equal(EXPECTED.navigation.source, "_sidebar.md");
  assert.deepEqual(EXPECTED.navigation.lists, {
    main: [
      { title: "Handbook", url: "/" },
      { title: "GitHub", url: "https://github.com/velella-sh/orbit" },
    ],
    docs: [
      { title: "Home", url: "/" },
      { title: "Guide", children: [{ title: "Install the kit", url: "/guide/install/" }] },
      { title: "Repository", url: "https://github.com/velella-sh/orbit" },
      { title: "Ignored", url: "https://example.com" },
    ],
  });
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

test("each unsupported item is reported at its own span", () => {
  assert.deepEqual(
    EXPECTED.diagnostics.map((finding) => [finding.id, finding.pos.file, finding.pos.line]),
    [
      ["docsify.alias", "index.html", 19],
      ["docsify.setting", "index.html", 21],
      ["docsify.plugin", "index.html", 21],
      ["docsify.plugin", "index.html", 21],
      ["docsify.setting", "index.html", 22],
      ["docsify.plugin", "index.html", 26],
      ["docsify.directive", "README.md", 5],
      ["docsify.route", "README.md", 9],
      ["docsify.directive", "_coverpage.md", 9],
      ["docsify.cover", "_coverpage.md", 5],
      ["docsify.vue", "guide/install.md", 5],
      ["docsify.vue", "guide/install.md", 7],
      ["docsify.nav-link", "_sidebar.md", 4],
      ["docsify.nav-group", "_sidebar.md", 2],
      ["docsify.sidebar-directive", "_sidebar.md", 6],
      ["docsify.nav-link", "_sidebar.md", 7],
    ],
  );
  for (const finding of EXPECTED.diagnostics) {
    assert.equal(finding.pos.endLine, finding.pos.line, "a finding stays on one line");
    assert.ok(finding.pos.column >= 1, "a finding names a column");
  }
  assert.equal(EXPECTED.diagnostics.filter((finding) => finding.severity === "error").length, 0);
});

test("the fixture checks in the constructs it reports", () => {
  assert.match(read("index.html"), /plugins: \[DocsifySearch, DocsifyCopyCode\]/u);
  assert.match(read("index.html"), /'\/old\/\(\.\*\)': '\/guide\/install'/u);
  assert.match(read("README.md"), /^## Start here \{docsify-ignore\}$/mu);
  assert.match(read("README.md"), /\(#\/guide\/missing\)/u);
  assert.match(read("guide/install.md"), /^\{\{ version \}\}$/mu);
  assert.match(read("guide/install.md"), /v-if="offline"/u);
  assert.match(read("_sidebar.md"), /':ignore'\)/u);
  assert.match(read("_coverpage.md"), /^!\[Orbit mark\]\(_media\/orbit\.svg\)$/mu);
  assert.match(read("_media/orbit.svg"), /^<svg\b/u);
  assert.match(readFileSync(join(FIXTURE, "README.md"), "utf8"), /^# Docsify import fixture$/mu);
});
