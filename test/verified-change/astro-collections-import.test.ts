import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateScope, type Scope } from "../../scripts/acceptance.ts";
import { CASES } from "../../scripts/acceptance/cases.ts";
import type * as Contracts from "../../src/contracts/index.ts";
import type * as CollectionsModule from "../../src/import/astro/collections.ts";
import type * as ImportModule from "../../src/import/astro/index.ts";
import type * as SourceModule from "../../src/import/source.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dir = fileURLToPath(new URL("../fixtures/verified-change/astro-collections-import/", import.meta.url));
const id = "acc-030-astro-collections-import";

const INPUTS = [
  "src/content/config.ts",
  "src/content/blog/first-post.md",
  "src/content/blog/draft-note.md",
  "src/content/blog/broken.md",
  "src/content/blog/incomplete.md",
  "src/content/authors/ada.json",
  "src/content/authors/grace.yaml",
  "src/content/authors/bad.json",
  "src/content/notes/private.md",
];

let compiled: string;
let installed: {
  readonly contracts: typeof Contracts;
  readonly collections: typeof CollectionsModule;
  readonly importer: typeof ImportModule;
  readonly source: typeof SourceModule;
};

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "mizzen-astro-package-"));
  execFileSync(
    process.execPath,
    [join(root, "node_modules/typescript/bin/tsc"), "-p", join(root, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: root, stdio: "pipe" },
  );
  for (const path of ["package.json", "bin", "schema"]) cpSync(join(root, path), join(compiled, path), { recursive: true });
  symlinkSync(join(root, "node_modules"), join(compiled, "node_modules"), "junction");
  const load = async <T>(path: string): Promise<T> => (await import(pathToFileURL(join(compiled, "dist", path)).href)) as T;
  installed = {
    contracts: await load("contracts/index.js"),
    collections: await load("import/astro/collections.js"),
    importer: await load("import/astro/index.js"),
    source: await load("import/source.js"),
  };
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test(`${id} runs through the compiled package and records its result in the release gate`, () => {
  const observed = JSON.parse(
    execFileSync(
      process.execPath,
      [join(root, "scripts/acceptance.ts"), "--case", id, "--mizzen", join(compiled, "bin/mizzen.js"), "--json"],
      { encoding: "utf8" },
    ),
  ) as { readonly problems: readonly unknown[]; readonly cases: readonly unknown[] };
  assert.deepEqual(observed.problems, []);
  assert.deepEqual(observed.cases, [
    {
      id,
      ok: true,
      detail: "2 collections imported; astro.record at src/content/blog/broken.md:3:1; astro.reference at src/content/blog/broken.md:4:1",
    },
  ]);
});

test("the release scope requires a registered Astro collections case", () => {
  const scope = JSON.parse(readFileSync(join(root, "release/scope.json"), "utf8")) as Scope;
  const cases = CASES.map((entry) => entry.id);
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  assert.ok(validateScope(scope, cases.filter((entry) => entry !== id), changelog).includes(`astro-collections-import: unknown case ${id}`));
  assert.ok(validateScope({ ...scope, features: scope.features.filter((entry) => entry.case !== id) }, cases, changelog).includes(`case ${id}: no shipped feature runs it`));
});

test("the compiled package reads the pinned Astro collections fixture and diagnostics", async () => {
  const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8")) as {
    readonly version: number;
    readonly format: string;
    readonly contentRoot: string;
    readonly collections: readonly unknown[];
    readonly records: readonly unknown[];
    readonly diagnostics: readonly { readonly id: string; readonly severity: string; readonly file: string; readonly line: number; readonly message: string }[];
    readonly config: string;
    readonly outputs: Readonly<Record<string, string>>;
  };
  assert.equal(installed.contracts.ASTRO_COLLECTIONS_VERSION, expected.version);
  const result = installed.collections.readAstroCollectionsOf(
    INPUTS.map((path) => ({ path, text: readFileSync(join(dir, "source", path), "utf8") })),
  );
  assert.ok(result.site !== undefined);
  assert.deepEqual(
    {
      version: result.site.version,
      format: result.site.format,
      contentRoot: result.site.contentRoot,
      collections: result.site.collections,
      records: result.site.records,
    },
    {
      version: expected.version,
      format: expected.format,
      contentRoot: expected.contentRoot,
      collections: expected.collections,
      records: expected.records,
    },
  );
  assert.deepEqual(
    result.diagnostics.map((d) => ({
      id: d.id,
      severity: d.severity,
      file: d.pos?.file,
      line: d.pos?.line,
      message: d.message,
    })),
    expected.diagnostics,
  );
  const outcome = await installed.importer.astroImporter.import(installed.source.readImportSource(join(dir, "source")));
  assert.equal(outcome.config.contents, expected.config);
  assert.deepEqual(
    Object.fromEntries((outcome.outputs ?? []).map((output) => [output.destination, output.contents])),
    expected.outputs,
  );
});
