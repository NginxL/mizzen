// acc-030-readthedocs-import: the compiled package parses the checked-in `.readthedocs.yaml` into the pinned public
// configuration, imports the multilingual source with the real readthedocs importer, keeps the Persian and German
// catalogs as translated pages, reports every unsupported hosting setting at its config line in the accuracy output,
// and leaves the reStructuredText page and the page outside the docs folder as manual items. The package is compiled
// into a temporary folder, so this exercises what a consumer installs; an absent or unexecuted case fails because this
// test would not pass.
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
import type * as ConfigModule from "../../src/import/readthedocs/config.ts";
import type * as ImportModule from "../../src/import/readthedocs/index.ts";
import type * as MappingModule from "../../src/import/mapping.ts";
import type * as SourceModule from "../../src/import/source.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/readthedocs-import/", import.meta.url));

interface Expected {
  readonly version: number;
  readonly file: string;
  readonly docsRoot: string;
  readonly builder: string;
  readonly tools: readonly unknown[];
  readonly settings: readonly unknown[];
  readonly languages: readonly unknown[];
  readonly diagnostics: readonly { readonly id: string; readonly severity: string; readonly line: number }[];
  readonly unsupported: readonly { readonly path: string; readonly reason: string }[];
  readonly pages: Readonly<Record<string, { readonly destination: string; readonly contents: string; readonly blocks?: readonly unknown[] }>>;
}

interface Installed {
  readonly contracts: typeof Contracts;
  readonly config: typeof ConfigModule;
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
  compiled = mkdtempSync(join(tmpdir(), "readthedocs-import-package-"));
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
    config: await load("import/readthedocs/config.js"),
    importer: await load("import/readthedocs/index.js"),
    mapping: await load("import/mapping.js"),
    accuracy: await load("import/accuracy.js"),
    source: await load("import/source.js"),
  };
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1682 the installed package parses the pinned configuration and reports every unsupported setting", () => {
  const expected = fixture<Expected>("expected.json");
  assert.equal(installed.contracts.READTHEDOCS_CONFIG_VERSION, 1);
  assert.equal(installed.contracts.READTHEDOCS_CONFIG_VERSION, expected.version);

  const parsed = installed.config.readTheDocsConfigurationOf(expected.file, readFileSync(join(DIR, "source", expected.file), "utf8"));
  assert.ok(parsed.config !== undefined);
  assert.deepEqual(
    { docsRoot: parsed.config.docsRoot, builder: parsed.config.builder, tools: parsed.config.tools, settings: parsed.config.settings },
    { docsRoot: expected.docsRoot, builder: expected.builder, tools: expected.tools, settings: expected.settings },
  );
  assert.deepEqual(
    parsed.diagnostics.map((finding) => [finding.id, finding.severity, finding.pos?.line]),
    expected.diagnostics.map((finding) => [finding.id, finding.severity, finding.line]),
  );
});

test("#1682 the installed importer carries the multilingual pages and both catalog languages", async () => {
  const expected = fixture<Expected>("expected.json");
  const source = installed.source.readImportSource(join(DIR, "source"));
  const outcome = await installed.importer.readthedocsImporter.import(source);

  assert.deepEqual(parse(outcome.config.contents).languages, expected.languages);
  assert.deepEqual(
    Object.fromEntries(
      outcome.pages.map((page) => [
        page.source,
        { destination: page.destination, contents: page.contents, ...(page.blocks === undefined ? {} : { blocks: page.blocks }) },
      ]),
    ),
    expected.pages,
  );
  assert.deepEqual(
    outcome.files.filter((file) => file.kind === "unsupported").map((file) => [file.path, file.reason]),
    expected.unsupported.map((file) => [file.path, file.reason]),
  );
  assert.deepEqual(outcome.assets.map((asset) => [asset.source, asset.destination]), [["docs/assets/logo.png", "assets/logo.png"]]);
  assert.equal(outcome.urls, undefined);
});

test("#1682 the accuracy output names each unsupported setting, the .rst page, and the outside page", async () => {
  const expected = fixture<Expected>("expected.json");
  const source = installed.source.readImportSource(join(DIR, "source"));
  const outcome = await installed.importer.readthedocsImporter.import(source);
  const { mappings } = installed.mapping.buildMappings(outcome.files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const accuracy = installed.accuracy.accuracyReport(outcome.pages, mappings, outcome.diagnostics);

  const config = accuracy.files.find((file) => file.source === ".readthedocs.yaml");
  assert.equal(config?.status, "approximate");
  assert.deepEqual(
    config?.blocks.map((block) => [block.line, block.status]),
    expected.diagnostics.filter((finding) => finding.severity === "warning").map((finding) => [finding.line, "approximate"]),
  );
  assert.deepEqual(
    accuracy.files.filter((file) => file.status === "manual").map((file) => file.source),
    expected.unsupported.map((file) => file.path),
  );
  assert.equal(accuracy.counts.files.full, 5);
});
