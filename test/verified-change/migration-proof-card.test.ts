// acc-030-migration-proof-card: the compiled package imports the checked-in source with the real plain importer,
// builds the pinned canonical card from its own accuracy and coverage reports, keeps the unresolved manual item
// visible and the migration incomplete, gives the same bytes whatever order the reports list their files in, withholds
// an item outside the public path list, and refuses a machine-local manual source. The package is compiled into a
// temporary folder, so this exercises what a consumer installs; an absent or unexecuted case fails because this test
// would not pass.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as AccuracyModule from "../../src/import/accuracy.ts";
import type { AccuracyReport } from "../../src/import/accuracy.ts";
import type * as CoverageModule from "../../src/import/coverage.ts";
import type { CoverageReport } from "../../src/import/coverage.ts";
import type * as InventoryModule from "../../src/import/inventory.ts";
import type * as LinksModule from "../../src/import/links.ts";
import type * as MappingModule from "../../src/import/mapping.ts";
import type * as PlainModule from "../../src/import/plain.ts";
import type * as ProofCardModule from "../../src/import/proof-card.ts";
import type { MigrationProofCardInput } from "../../src/import/proof-card.ts";
import type * as SourceModule from "../../src/import/source.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/migration-proof-card/", import.meta.url));

interface Expected {
  readonly version: number;
  readonly input: string;
  readonly card: string;
  readonly manual: { readonly source: string; readonly line: number; readonly note: string };
  readonly coverage: { readonly before: unknown; readonly after: unknown };
  readonly refused: { readonly fixture: string; readonly codes: readonly string[] };
  readonly withheld: { readonly source: string };
}

interface Installed {
  readonly proof: typeof ProofCardModule;
  readonly accuracy: typeof AccuracyModule;
  readonly coverage: typeof CoverageModule;
  readonly inventory: typeof InventoryModule;
  readonly links: typeof LinksModule;
  readonly mapping: typeof MappingModule;
  readonly plain: typeof PlainModule;
  readonly source: typeof SourceModule;
}

let compiled: string;
let installed: Installed;

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "migration-proof-card-package-"));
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
    proof: await load("import/proof-card.js"),
    accuracy: await load("import/accuracy.js"),
    coverage: await load("import/coverage.js"),
    inventory: await load("import/inventory.js"),
    links: await load("import/links.js"),
    mapping: await load("import/mapping.js"),
    plain: await load("import/plain.js"),
    source: await load("import/source.js"),
  };
});

after(() => rmSync(compiled, { recursive: true, force: true }));

/** The reports the installed importer computes for the checked-in source folder. */
async function reports(): Promise<{ accuracy: AccuracyReport; coverage: CoverageReport }> {
  const source = installed.source.readImportSource(join(DIR, "source"));
  const outcome = await installed.plain.plainImporter.import(source);
  const { files } = installed.inventory.inventoryOf(source.files, outcome.files);
  const { mappings, diagnostics } = installed.mapping.buildMappings(files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const links = installed.links.rewriteLinks(outcome.pages, mappings);
  const found = [...outcome.diagnostics, ...diagnostics, ...links.diagnostics];
  return {
    accuracy: installed.accuracy.accuracyReport(links.pages, mappings, found),
    coverage: installed.coverage.coverageReport(links.pages, mappings, links.counts),
  };
}

test("#1657 the installed package builds the pinned card from a real import and keeps the manual item visible", async () => {
  const expected = fixture<Expected>("expected.json");
  const contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as { MIGRATION_PROOF_CARD_VERSION: number };
  assert.equal(contracts.MIGRATION_PROOF_CARD_VERSION, expected.version);
  assert.equal(contracts.MIGRATION_PROOF_CARD_VERSION, 1);

  const input = fixture<MigrationProofCardInput>(expected.input);
  const computed = await reports();
  assert.deepEqual({ accuracy: input.accuracy, coverage: input.coverage }, computed);

  const built = installed.proof.migrationProofCardOf({ ...computed, public: input.public });
  assert.deepEqual(built.diagnostics, []);
  assert.ok(built.card !== undefined);
  assert.equal(installed.proof.migrationProofCardJson(built.card), readFileSync(join(DIR, expected.card), "utf8"));
  assert.equal(built.card.complete, false);
  assert.deepEqual(built.card.unresolved, [expected.manual]);
  assert.deepEqual(built.card.coverage, expected.coverage);
  assert.equal(built.card.files.manual, 1);

  const reversed: MigrationProofCardInput = {
    accuracy: { ...computed.accuracy, files: [...computed.accuracy.files].reverse() },
    coverage: { ...computed.coverage, files: [...computed.coverage.files].reverse() },
    public: [...input.public].reverse(),
  };
  assert.equal(installed.proof.migrationProofCardJson(installed.proof.migrationProofCardOf(reversed).card!), installed.proof.migrationProofCardJson(built.card), "order never changes the bytes");
});

test("#1657 an item outside public is withheld, and a machine-local manual source is refused with its code", async () => {
  const expected = fixture<Expected>("expected.json");
  const computed = await reports();
  const input = fixture<MigrationProofCardInput>(expected.input);
  const hidden = installed.proof.migrationProofCardOf({ ...computed, public: input.public.filter((path) => path !== expected.withheld.source) });
  assert.ok(hidden.card !== undefined);
  assert.deepEqual(hidden.card.unresolved, []);
  assert.equal(hidden.card.withheld, 1);
  assert.equal(hidden.card.complete, false);
  assert.equal(installed.proof.migrationProofCardJson(hidden.card).includes(expected.withheld.source), false);

  const refused = fixture<MigrationProofCardInput>(expected.refused.fixture);
  const built = installed.proof.migrationProofCardOf(refused);
  assert.equal(built.card, undefined);
  assert.deepEqual(built.diagnostics.map(({ id, severity }) => ({ id, severity })), [{ id: expected.refused.codes[0], severity: "error" }]);
  const text = JSON.stringify(built.diagnostics);
  assert.equal(text.includes("/Users/"), false, "a local absolute path never reaches public output");
});
