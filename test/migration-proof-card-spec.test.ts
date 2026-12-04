// acc-030-migration-proof-card contract: the checked-in input is exactly the accuracy and coverage report the plain
// importer computes for the fixture source, the checked-in card is canonical JSON that names the manual item, and the
// refused fixture names a machine-local source with the recorded code.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { MigrationProofCard } from "../src/contracts/migration-proof-card.ts";
import { MIGRATION_PROOF_CARD_VERSION } from "../src/contracts/version.ts";
import { canonicalJson } from "../src/data/lock.ts";
import { accuracyReport } from "../src/import/accuracy.ts";
import { coverageReport } from "../src/import/coverage.ts";
import { inventoryOf } from "../src/import/inventory.ts";
import { rewriteLinks } from "../src/import/links.ts";
import { buildMappings } from "../src/import/mapping.ts";
import { plainImporter } from "../src/import/plain.ts";
import { readImportSource } from "../src/import/source.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/migration-proof-card/", import.meta.url));

interface Input {
  readonly accuracy: unknown;
  readonly coverage: unknown;
  readonly public: readonly string[];
}

interface Expected {
  readonly version: number;
  readonly input: string;
  readonly card: string;
  readonly manual: { readonly source: string; readonly line: number; readonly note: string };
  readonly coverage: { readonly before: unknown; readonly after: unknown };
  readonly refused: { readonly fixture: string; readonly codes: readonly string[] };
  readonly withheld: { readonly source: string };
}

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

test("the checked-in reports are what the plain importer computes for the fixture source", async () => {
  const source = readImportSource(join(DIR, "source"));
  const outcome = await plainImporter.import(source);
  const { files } = inventoryOf(source.files, outcome.files);
  const { mappings, diagnostics } = buildMappings(files, outcome.pages, outcome.assets, outcome.config, outcome.urls, outcome.base);
  const links = rewriteLinks(outcome.pages, mappings);
  const found = [...outcome.diagnostics, ...diagnostics, ...links.diagnostics];
  const input = fixture<Input>(fixture<Expected>("expected.json").input);
  assert.deepEqual(
    { accuracy: input.accuracy, coverage: input.coverage },
    { accuracy: accuracyReport(links.pages, mappings, found), coverage: coverageReport(links.pages, mappings, links.counts) },
  );
});

test("the checked-in card is canonical and keeps the manual item visible", () => {
  const expected = fixture<Expected>("expected.json");
  assert.equal(expected.version, MIGRATION_PROOF_CARD_VERSION);
  assert.equal(MIGRATION_PROOF_CARD_VERSION, 1);
  const text = readFileSync(join(DIR, expected.card), "utf8");
  const card = JSON.parse(text) as MigrationProofCard;
  assert.equal(text, `${canonicalJson(card)}\n`);
  assert.equal(card.version, expected.version);
  assert.equal(card.format, "mizzen-migration-proof-card");
  assert.equal(card.complete, false);
  assert.deepEqual(card.unresolved, [expected.manual]);
  assert.deepEqual(card.coverage, expected.coverage);
  assert.equal(card.withheld, 0);
});

test("the refused fixture names a machine-local manual source", () => {
  const expected = fixture<Expected>("expected.json");
  const input = fixture<Input>(expected.refused.fixture);
  const manual = (input.accuracy as { readonly files: readonly { readonly source: string }[] }).files.find(
    (file) => file.source.startsWith("/Users/"),
  );
  assert.ok(manual !== undefined);
  assert.deepEqual(expected.refused.codes, ["migration-proof-card.report"]);
  assert.equal(input.public.includes(manual.source), true);
});
