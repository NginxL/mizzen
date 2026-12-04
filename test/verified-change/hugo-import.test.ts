// acc-030-hugo-import: the compiled package parses the checked-in `hugo.toml` into the pinned public configuration,
// imports the real Hugo fixture with the real importer, writes the mapped project, rewrites bundle and static asset
// references, and reports every unsupported setting, front matter key, and shortcode at its source line. The package
// is compiled into a temporary folder, so this exercises what a consumer installs; an absent or unexecuted case fails
// because this test would not pass.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as AccuracyModule from "../../src/import/accuracy.ts";
import type * as Contracts from "../../src/contracts/index.ts";
import type * as ConfigModule from "../../src/import/hugo/config.ts";
import type * as GenerateModule from "../../src/import/generate.ts";
import type * as ImportModule from "../../src/import/hugo/index.ts";
import type * as LinksModule from "../../src/import/links.ts";
import type * as MappingModule from "../../src/import/mapping.ts";
import type * as PageModule from "../../src/import/hugo/page.ts";
import type * as SourceModule from "../../src/import/source.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/hugo-import/", import.meta.url));

interface Expected {
  readonly version: number;
  readonly configuration: unknown;
  readonly configDiagnostics: readonly { readonly id: string; readonly line: number }[];
  readonly pages: Readonly<Record<string, { readonly destination: string; readonly contents: string; readonly frontMatter: readonly unknown[]; readonly shortcodes: readonly unknown[] }>>;
  readonly assets: readonly (readonly [string, string])[];
  readonly unsupported: readonly (readonly [string, string])[];
  readonly diagnostics: readonly { readonly id: string; readonly severity: string; readonly file: string; readonly line: number }[];
  readonly rewritten: Readonly<Record<string, string>>;
}

interface Installed {
  readonly contracts: typeof Contracts;
  readonly config: typeof ConfigModule;
  readonly page: typeof PageModule;
  readonly importer: typeof ImportModule;
  readonly generate: typeof GenerateModule;
  readonly mapping: typeof MappingModule;
  readonly links: typeof LinksModule;
  readonly accuracy: typeof AccuracyModule;
  readonly source: typeof SourceModule;
}

let compiled: string;
let installed: Installed;

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "hugo-import-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  const load = async <T>(path: string): Promise<T> => (await import(pathToFileURL(join(compiled, "dist", path)).href)) as T;
  installed = {
    contracts: await load("contracts/index.js"),
    config: await load("import/hugo/config.js"),
    page: await load("import/hugo/page.js"),
    importer: await load("import/hugo/index.js"),
    generate: await load("import/generate.js"),
    mapping: await load("import/mapping.js"),
    links: await load("import/links.js"),
    accuracy: await load("import/accuracy.js"),
    source: await load("import/source.js"),
  };
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1691 the installed package parses the pinned configuration and reports every unsupported setting", () => {
  const expected = fixture<Expected>("expected.json");
  assert.equal(installed.contracts.HUGO_IMPORT_VERSION, 1);
  assert.equal(installed.contracts.HUGO_IMPORT_VERSION, expected.version);

  const parsed = installed.config.readHugoConfigurationOf("hugo.toml", readFileSync(join(DIR, "source/hugo.toml"), "utf8"));
  assert.deepEqual(parsed.config, expected.configuration);
  assert.deepEqual(
    parsed.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]),
    expected.configDiagnostics.map((finding) => [finding.id, "warning", finding.line]),
  );
});

test("#1691 the installed importer carries the pages, bundle images, static files, and unsupported files", async () => {
  const expected = fixture<Expected>("expected.json");
  const source = installed.source.readImportSource(join(DIR, "source"));
  const outcome = await installed.importer.hugoImporter.import(source);
  const config = installed.config.readHugoConfigurationOf("hugo.toml", readFileSync(join(DIR, "source/hugo.toml"), "utf8")).config!;

  assert.deepEqual(
    Object.fromEntries(
      Object.keys(expected.pages).map((path) => {
        const page = installed.page.convertHugoPage(path, source.read(path), config.taxonomies, {
          files: source.files,
          contentDir: config.contentDir,
          staticDir: config.staticDir,
        });
        return [
          path,
          { destination: page.destination, contents: page.contents, frontMatter: page.frontMatter, shortcodes: page.shortcodes },
        ];
      }),
    ),
    expected.pages,
  );
  assert.deepEqual(
    outcome.pages.map((page) => [page.source, page.destination, page.contents]),
    Object.entries(expected.pages).map(([source, page]) => [source, page.destination, page.contents]),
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
});

test("#1691 the installed package writes the mapped project and rewrites asset references", async () => {
  const expected = fixture<Expected>("expected.json");
  const source = installed.source.readImportSource(join(DIR, "source"));
  const outcome = await installed.importer.hugoImporter.import(source);
  const { mappings } = installed.mapping.buildMappings(outcome.files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const links = installed.links.rewriteLinks(outcome.pages, mappings, { base: outcome.base!, contentRoot: outcome.contentRoot! });
  assert.deepEqual(Object.fromEntries(links.pages.map((page) => [page.source, page.contents])), expected.rewritten);

  const destination = join(compiled, "out");
  const generated = installed.generate.generateProject({
    source,
    destination,
    mappings,
    pages: links.pages,
    assets: outcome.assets,
    config: outcome.config,
  });
  assert.deepEqual(generated.diagnostics, []);
  assert.deepEqual(generated.files, [
    ".mizzen-import.json",
    "guide/cover.png",
    "guide/index.md",
    "guide/setup.md",
    "images/logo.svg",
    "index.md",
    "mizzen.yml",
    "posts/first.md",
    "robots.txt",
  ]);
  assert.deepEqual(
    readFileSync(join(destination, "guide/cover.png")),
    readFileSync(join(DIR, "source/content/guide/cover.png")),
    "the page-bundle image is copied byte for byte",
  );
  assert.match(readFileSync(join(destination, "guide/index.md"), "utf8"), /!\[Cover\]\(\/handbook\/guide\/cover\.png\)/);
  assert.match(readFileSync(join(destination, "guide/index.md"), "utf8"), /!\[The guide cover\]\(\/handbook\/guide\/cover\.png "Cover"\)/);
  assert.equal(readFileSync(join(destination, "mizzen.yml"), "utf8"), 'title: "Hugo Handbook"\nbase: "/handbook"\n');
});

test("#1691 the accuracy report names every unmapped shortcode and unsupported setting at its line", async () => {
  const expected = fixture<Expected>("expected.json");
  const source = installed.source.readImportSource(join(DIR, "source"));
  const outcome = await installed.importer.hugoImporter.import(source);
  const { mappings } = installed.mapping.buildMappings(outcome.files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const accuracy = installed.accuracy.accuracyReport(outcome.pages, mappings, outcome.diagnostics);

  const config = accuracy.files.find((file) => file.source === "hugo.toml");
  assert.equal(config?.status, "approximate");
  assert.deepEqual(
    config?.blocks.map((block) => [block.line, block.status]),
    expected.configDiagnostics.map((finding) => [finding.line, "approximate"]),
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
  assert.match(setup?.blocks.find((block) => block.line === 11)?.note ?? "", /youtube/);
  assert.match(setup?.blocks.find((block) => block.line === 9)?.note ?? "", /missing\.png/);
  assert.deepEqual(accuracy.counts.files, { full: 5, approximate: 3, manual: 4 });
});
