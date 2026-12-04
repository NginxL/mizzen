// acc-030-jekyll-import: the compiled package reads the checked-in Jekyll fixture, keeps each page's exact URL,
// copies the image, reports the plugin and Liquid tags as manual items, writes byte-identical projects twice, and
// builds the generated project. The package is compiled into a temporary folder, so this exercises what a consumer
// installs, not the test sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Diagnostic } from "../../src/contracts/index.ts";
import type * as BuildModule from "../../src/pipeline/build.ts";
import type * as GenerateModule from "../../src/import/generate.ts";
import type * as InventoryModule from "../../src/import/inventory.ts";
import type * as JekyllContractModule from "../../src/import/jekyll/contract.ts";
import type * as JekyllModule from "../../src/import/jekyll/index.ts";
import type * as LinksModule from "../../src/import/links.ts";
import type * as MappingModule from "../../src/import/mapping.ts";
import type * as SourceModule from "../../src/import/source.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/jekyll-import/", import.meta.url));
const THEME = fileURLToPath(new URL("../../../lateen", import.meta.url));

interface Expected {
  readonly version: number;
  readonly format: string;
  readonly config: string;
  readonly files: readonly unknown[];
  readonly diagnostics: readonly Diagnostic[];
}

let compiled: string;
let project: string;
let sourceOf: typeof SourceModule;
let jekyll: typeof JekyllModule;
let inventory: typeof InventoryModule;
let mapping: typeof MappingModule;
let links: typeof LinksModule;
let generate: typeof GenerateModule;
let build: typeof BuildModule;
let contract: typeof JekyllContractModule;

/** Reads the checked-in expected result from the copied fixture. */
function expected(): Expected {
  return JSON.parse(readFileSync(join(project, "expected.json"), "utf8")) as Expected;
}

/** Runs the shared import stages over the copied source with the compiled modules. */
async function pipeline() {
  const source = sourceOf.readImportSource(join(project, "source"));
  const outcome = await jekyll.jekyllImporter.import(source);
  const { files } = inventory.inventoryOf(source.files, outcome.files);
  const { mappings, diagnostics } = mapping.buildMappings(files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const rewritten = links.rewriteLinks(outcome.pages, mappings, {
    ...(outcome.base === undefined ? {} : { base: outcome.base }),
  });
  return { source, outcome, mappings, diagnostics: [...outcome.diagnostics, ...diagnostics, ...rewritten.diagnostics], rewritten };
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "jekyll-import-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  // The build reads schema/config.schema.json at import time, so the built module needs the package's schema folder.
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  project = join(compiled, "fixture");
  cpSync(DIR, project, { recursive: true });

  const load = async <T>(path: string): Promise<T> =>
    (await import(pathToFileURL(join(compiled, "dist", path)).href)) as T;
  sourceOf = await load<typeof SourceModule>("import/source.js");
  jekyll = await load<typeof JekyllModule>("import/jekyll/index.js");
  inventory = await load<typeof InventoryModule>("import/inventory.js");
  mapping = await load<typeof MappingModule>("import/mapping.js");
  links = await load<typeof LinksModule>("import/links.js");
  generate = await load<typeof GenerateModule>("import/generate.js");
  build = await load<typeof BuildModule>("pipeline/build.js");
  contract = await load<typeof JekyllContractModule>("import/jekyll/contract.js");
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("the installed package reports the Jekyll contract version", () => {
  assert.equal(contract.JEKYLL_IMPORT_VERSION, 1);
  assert.equal(expected().version, contract.JEKYLL_IMPORT_VERSION);
  assert.equal(expected().format, contract.JEKYLL_IMPORT_FORMAT);
});

test("the installed package maps the fixture and reports the plugin, layout, and Liquid tags", async () => {
  const result = await pipeline();
  const checked = expected();
  assert.equal(result.outcome.config.contents, checked.config);
  assert.deepEqual(result.mappings, checked.files);
  assert.deepEqual(result.diagnostics, checked.diagnostics);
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
  assert.deepEqual(
    result.diagnostics.map((finding) => [finding.id, finding.severity]),
    [
      ["import-jekyll.plugin", "warning"],
      ["import-jekyll.front-matter", "warning"],
      ["import-jekyll.liquid", "warning"],
      ["import-jekyll.liquid", "warning"],
    ],
  );
  assert.equal(result.outcome.assets.length, 1);
  assert.deepEqual(result.outcome.assets[0], { source: "assets/orbit.svg", destination: "assets/orbit.svg" });
});

test("two installed imports write byte-identical projects", async () => {
  const written: string[][] = [];
  for (const name of ["one", "two"]) {
    const destination = join(compiled, name);
    const result = await pipeline();
    const generated = generate.generateProject({
      source: result.source,
      destination,
      mappings: result.mappings,
      pages: result.rewritten.pages,
      assets: result.outcome.assets,
      config: result.outcome.config,
    });
    assert.deepEqual(generated.diagnostics, []);
    written.push(generated.files.map((path) => `${path}\n${readFileSync(join(destination, path), "utf8")}`));
  }
  assert.deepEqual(written[0], written[1]);
  assert.equal(readFileSync(join(compiled, "one", "assets/orbit.svg"), "utf8"), readFileSync(join(project, "source/assets/orbit.svg"), "utf8"));
  assert.match(readFileSync(join(compiled, "one", "guide/setup.md"), "utf8"), /^permalink: "\/guide\/setup\.html"$/mu);
});

test("the generated project builds the exact Jekyll URLs from the installed package", async () => {
  const destination = join(compiled, "site-project");
  const site = join(compiled, "site");
  const result = await pipeline();
  generate.generateProject({
    source: result.source,
    destination,
    mappings: result.mappings,
    pages: result.rewritten.pages,
    assets: result.outcome.assets,
    config: result.outcome.config,
  });

  const built = await build.build({ root: destination, out: site, themeRoot: THEME, defaultLayout: "doc" });
  assert.deepEqual(built.diagnostics.filter((finding) => finding.severity === "error"), []);
  assert.deepEqual(built.diagnostics.filter((finding) => finding.id === "link.missing-page"), []);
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
});
