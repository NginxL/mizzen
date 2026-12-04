// acc-030-nextra-import: the compiled package reads the checked-in Nextra source into the pinned page order, the
// source and destination URL of every page, and the common-versus-custom component report; the real nextra importer
// keeps the converted, common, and custom pages, copies both assets, writes the _meta navigation, and reports every
// unsupported _meta key and component at its line. The package is compiled into a temporary folder, so this exercises
// what a consumer installs; an absent or unexecuted case fails because this test would not pass.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
import type * as AccuracyModule from "../../src/import/accuracy.ts";
import type * as Contracts from "../../src/contracts/index.ts";
import type * as ImportModule from "../../src/import/nextra/index.ts";
import type * as MappingModule from "../../src/import/mapping.ts";
import type * as SiteModule from "../../src/import/nextra/site.ts";
import type * as SourceModule from "../../src/import/source.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/nextra-import/", import.meta.url));
const INPUTS = [
  "pages/_meta.json",
  "pages/index.mdx",
  "pages/guide/_meta.json",
  "pages/guide/index.mdx",
  "pages/guide/install.mdx",
  "pages/guide/deploy.mdx",
  "pages/reference/_meta.json",
  "pages/reference/api.md",
  "pages/reference/legacy.mdx",
  "pages/reference/changelog.md",
];

interface Expected {
  readonly version: number;
  readonly format: string;
  readonly pagesRoot: string;
  readonly navigation: readonly {
    readonly source: string;
    readonly sourceUrl: string;
    readonly destination: string;
    readonly url: string;
    readonly title: string;
  }[];
  readonly folders: readonly unknown[];
  readonly components: readonly unknown[];
  readonly diagnostics: readonly {
    readonly id: string;
    readonly severity: string;
    readonly file: string;
    readonly line: number;
    readonly message: string;
  }[];
  readonly pages: Readonly<Record<string, { readonly destination: string; readonly contents: string }>>;
  readonly assets: readonly (readonly [string, string])[];
  readonly unsupported: readonly { readonly path: string; readonly reason: string }[];
  readonly navigationYaml: string;
}

interface Installed {
  readonly contracts: typeof Contracts;
  readonly site: typeof SiteModule;
  readonly importer: typeof ImportModule;
  readonly mapping: typeof MappingModule;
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
  compiled = mkdtempSync(join(tmpdir(), "nextra-import-package-"));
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
    site: await load("import/nextra/site.js"),
    importer: await load("import/nextra/index.js"),
    mapping: await load("import/mapping.js"),
    accuracy: await load("import/accuracy.js"),
    source: await load("import/source.js"),
  };
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1687 the installed package reads the pinned page order, URLs, folders, and component report", () => {
  const expected = fixture<Expected>("expected.json");
  assert.equal(installed.contracts.NEXTRA_IMPORT_VERSION, 1);
  assert.equal(installed.contracts.NEXTRA_IMPORT_VERSION, expected.version);

  const result = installed.site.readNextraSiteOf(
    INPUTS.map((path) => ({ path, text: readFileSync(join(DIR, "source", path), "utf8") })),
  );
  assert.ok(result.site !== undefined);
  assert.deepEqual(
    { format: result.site.format, pagesRoot: result.site.pagesRoot, navigation: result.site.navigation, folders: result.site.folders, components: result.site.components },
    { format: expected.format, pagesRoot: expected.pagesRoot, navigation: expected.navigation, folders: expected.folders, components: expected.components },
  );
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.file, finding.pos?.line, finding.message]),
    expected.diagnostics.map((finding) => [finding.id, finding.severity, finding.file, finding.line, finding.message]),
  );
});

test("#1687 the installed importer keeps every page, both assets, and the _meta navigation", async () => {
  const expected = fixture<Expected>("expected.json");
  const source = installed.source.readImportSource(join(DIR, "source"));
  const outcome = await installed.importer.nextraImporter.import(source);

  assert.deepEqual(
    Object.fromEntries(outcome.pages.map((page) => [page.source, { destination: page.destination, contents: page.contents }])),
    expected.pages,
  );
  assert.deepEqual(outcome.assets.map((asset) => [asset.source, asset.destination]), expected.assets);
  assert.equal(outcome.navigation?.contents, expected.navigationYaml);
  assert.deepEqual(
    outcome.files.filter((file) => file.kind === "unsupported").map((file) => [file.path, file.reason]),
    expected.unsupported.map((file) => [file.path, file.reason]),
  );
});

test("#1687 the destination URL order matches the source URL order and the accuracy report names every component", async () => {
  const expected = fixture<Expected>("expected.json");
  const source = installed.source.readImportSource(join(DIR, "source"));
  const outcome = await installed.importer.nextraImporter.import(source);
  const { mappings } = installed.mapping.buildMappings(outcome.files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const bySource = new Map(mappings.map((mapping) => [mapping.source, mapping.url]));
  assert.deepEqual(
    expected.navigation.map((page) => bySource.get(page.source)),
    expected.navigation.map((page) => page.url),
  );

  const accuracy = installed.accuracy.accuracyReport(outcome.pages, mappings, outcome.diagnostics);
  const install = accuracy.files.find((file) => file.source === "pages/guide/install.mdx");
  assert.equal(install?.status, "approximate");
  assert.deepEqual(
    install?.blocks.map((block) => [block.line, block.status]),
    [
      [5, "approximate"],
      [6, "approximate"],
      [7, "approximate"],
      [10, "approximate"],
    ],
  );
  assert.deepEqual(
    accuracy.files.filter((file) => file.destination === undefined).map((file) => file.source),
    expected.unsupported.map((file) => file.path),
  );
  assert.equal(accuracy.files.find((file) => file.source === "pages/_meta.json")?.status, "manual");
  assert.equal(accuracy.files.find((file) => file.source === "pages/index.mdx")?.status, "approximate");

  const main = (parse(outcome.navigation?.contents ?? "") as { main: { title: string }[] }).main;
  assert.deepEqual(main.map((entry) => entry.title), ["Overview", "Getting started", "Reference"]);
});
