// acc-030-docsify-import: the compiled package reads the checked-in Docsify fixture, turns the shell configuration,
// sidebar, navbar, cover, and aliases into a project, reports what a person still owns, writes byte-identical projects
// twice, and builds the generated site. The package is compiled into a temporary folder, so this exercises what a
// consumer installs, not the test sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Diagnostic } from "../../src/contracts/index.ts";
import type * as BuildModule from "../../src/pipeline/build.ts";
import type * as DocsifyContractModule from "../../src/import/docsify/contract.ts";
import type * as DocsifyModule from "../../src/import/docsify/index.ts";
import type * as GenerateModule from "../../src/import/generate.ts";
import type * as InventoryModule from "../../src/import/inventory.ts";
import type * as LinksModule from "../../src/import/links.ts";
import type * as MappingModule from "../../src/import/mapping.ts";
import type * as SourceModule from "../../src/import/source.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/docsify-import/", import.meta.url));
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
let docsify: typeof DocsifyModule;
let inventory: typeof InventoryModule;
let mapping: typeof MappingModule;
let links: typeof LinksModule;
let generate: typeof GenerateModule;
let build: typeof BuildModule;
let contract: typeof DocsifyContractModule;

/** Reads the checked-in expected result from the copied fixture. */
function expected(): Expected {
  return JSON.parse(readFileSync(join(project, "expected.json"), "utf8")) as Expected;
}

/** Runs the shared import stages over the copied source with the compiled modules. */
async function pipeline() {
  const source = sourceOf.readImportSource(join(project, "source"));
  const outcome = await docsify.docsifyImporter.import(source);
  const { files } = inventory.inventoryOf(source.files, outcome.files);
  const { mappings, diagnostics } = mapping.buildMappings(files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const rewritten = links.rewriteLinks(outcome.pages, mappings, {
    ...(outcome.base === undefined ? {} : { base: outcome.base }),
  });
  return { source, outcome, mappings, diagnostics: [...outcome.diagnostics, ...diagnostics, ...rewritten.diagnostics], rewritten };
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "docsify-import-package-"));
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
  docsify = await load<typeof DocsifyModule>("import/docsify/index.js");
  inventory = await load<typeof InventoryModule>("import/inventory.js");
  mapping = await load<typeof MappingModule>("import/mapping.js");
  links = await load<typeof LinksModule>("import/links.js");
  generate = await load<typeof GenerateModule>("import/generate.js");
  build = await load<typeof BuildModule>("pipeline/build.js");
  contract = await load<typeof DocsifyContractModule>("import/docsify/contract.js");
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("the installed package reports the Docsify contract version", () => {
  assert.equal(contract.DOCSIFY_IMPORT_VERSION, 1);
  assert.equal(expected().version, contract.DOCSIFY_IMPORT_VERSION);
  assert.equal(expected().format, contract.DOCSIFY_IMPORT_FORMAT);
});

test("the installed package maps the fixture and reports what a person still owns", async () => {
  const result = await pipeline();
  const checked = expected();
  assert.equal(result.outcome.config.contents, checked.config);
  assert.deepEqual(result.mappings, checked.files);
  assert.deepEqual(result.diagnostics, checked.diagnostics);
  assert.equal(result.outcome.assets.length, 1);
  assert.deepEqual(result.outcome.assets[0], { source: "_media/orbit.svg", destination: "assets/media/orbit.svg" });
  assert.deepEqual(
    [...new Set(result.diagnostics.map((finding) => finding.id))],
    [
      "docsify.alias",
      "docsify.setting",
      "docsify.plugin",
      "docsify.directive",
      "docsify.route",
      "docsify.cover",
      "docsify.vue",
      "docsify.nav-link",
      "docsify.nav-group",
      "docsify.sidebar-directive",
    ],
  );
  assert.equal(result.diagnostics.filter((finding) => finding.severity === "error").length, 0);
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
      ...(result.outcome.navigation === undefined ? {} : { navigation: result.outcome.navigation }),
    });
    assert.deepEqual(generated.diagnostics, []);
    written.push(generated.files.map((path) => `${path}\n${readFileSync(join(destination, path), "utf8")}`));
  }
  assert.deepEqual(written[0], written[1]);
  assert.equal(
    readFileSync(join(compiled, "one", "assets/media/orbit.svg"), "utf8"),
    readFileSync(join(project, "source/_media/orbit.svg"), "utf8"),
  );
  assert.match(readFileSync(join(compiled, "one", "_data/navigation.yml"), "utf8"), /^ {2}- title: Guide$/mu);
});

test("the generated project builds every Docsify route and serves the moved image", async () => {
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
    ...(result.outcome.navigation === undefined ? {} : { navigation: result.outcome.navigation }),
  });

  const built = await build.build({ root: destination, out: site, themeRoot: THEME, defaultLayout: "doc" });
  assert.deepEqual(built.diagnostics.filter((finding) => finding.severity === "error"), []);
  assert.deepEqual(built.diagnostics.filter((finding) => finding.id === "link.missing-page"), []);
  for (const path of ["index.html", "guide/index.html", "guide/install/index.html", "guide/advanced/index.html", "assets/media/orbit.svg"]) {
    assert.ok(existsSync(join(site, path)), path);
  }
  assert.match(readFileSync(join(site, "index.html"), "utf8"), /href="\/guide\/install\/"/u);
  assert.match(readFileSync(join(site, "index.html"), "utf8"), /src="\/assets\/media\/orbit\.svg"/u);
});
