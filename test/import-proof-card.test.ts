// acc-030-migration-proof-card-2: the builder turns the checked-in importer reports into the pinned canonical card,
// keeps the unresolved manual item visible and complete false, gives the same bytes whatever order the reports list
// their files in, withholds a manual item that is not public, replaces a note that quotes a machine-local path, and
// refuses a report whose manual source is not relative.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { MigrationProofCardInput } from "../src/import/proof-card.ts";
import { migrationProofCardJson, migrationProofCardOf } from "../src/import/proof-card.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/migration-proof-card/", import.meta.url));

interface Expected {
  readonly input: string;
  readonly card: string;
  readonly manual: { readonly source: string; readonly line: number; readonly note: string };
  readonly refused: { readonly fixture: string; readonly codes: readonly string[] };
  readonly withheld: { readonly source: string };
}

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** The checked-in input, as a deep copy so a case cannot change the shared fixture. */
function input(name = fixture<Expected>("expected.json").input): MigrationProofCardInput {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as MigrationProofCardInput;
}

/** A deep copy of the checked-in input. */
function copy(name = fixture<Expected>("expected.json").input): MigrationProofCardInput {
  return JSON.parse(JSON.stringify(input(name))) as MigrationProofCardInput;
}

test("the checked-in reports build the pinned canonical card with the manual item visible", () => {
  const expected = fixture<Expected>("expected.json");
  const built = migrationProofCardOf(input());
  assert.deepEqual(built.diagnostics, []);
  assert.ok(built.card !== undefined);
  assert.equal(migrationProofCardJson(built.card), readFileSync(join(DIR, expected.card), "utf8"));
  assert.equal(built.card.complete, false);
  assert.deepEqual(built.card.unresolved, [expected.manual]);
  assert.equal(built.card.withheld, 0);
  assert.equal(built.card.files.manual, 1);
  assert.equal(built.card.coverage.after.unsupported, 0);
});

test("the order the reports list their files in never changes the bytes", () => {
  const shuffled = copy();
  const first = migrationProofCardOf(input()).card;
  assert.ok(first !== undefined);
  const reversed = {
    ...shuffled,
    accuracy: { ...shuffled.accuracy, files: [...shuffled.accuracy.files].reverse() },
    coverage: { ...shuffled.coverage, files: [...shuffled.coverage.files].reverse() },
    public: [...shuffled.public].reverse(),
  };
  assert.equal(migrationProofCardJson(migrationProofCardOf(reversed).card!), migrationProofCardJson(first));
});

test("a manual item outside public is withheld and still keeps the migration incomplete", () => {
  const expected = fixture<Expected>("expected.json");
  const hidden = copy();
  const built = migrationProofCardOf({ ...hidden, public: hidden.public.filter((path) => path !== expected.withheld.source) });
  assert.deepEqual(built.diagnostics, []);
  assert.ok(built.card !== undefined);
  assert.deepEqual(built.card.unresolved, []);
  assert.equal(built.card.withheld, 1);
  assert.equal(built.card.complete, false);
  assert.equal(migrationProofCardJson(built.card).includes(expected.withheld.source), false);
});

test("a note that quotes a machine-local path is replaced while the item stays visible", () => {
  const local = copy();
  const manual = local.accuracy.files.find((file) => file.status === "manual");
  assert.ok(manual !== undefined);
  const note = "/Users/armin/private/notes.md is not a page";
  const replaced = { ...local, accuracy: { ...local.accuracy, files: local.accuracy.files.map((file) => (file === manual ? { ...file, blocks: file.blocks.map((block) => ({ ...block, note })) } : file)) } };
  const built = migrationProofCardOf(replaced);
  assert.ok(built.card !== undefined);
  assert.equal(built.card.unresolved[0]?.note, "needs a person");
  assert.deepEqual(built.diagnostics.map(({ id, severity }) => ({ id, severity })), [{ id: "migration-proof-card.note", severity: "warning" }]);
  assert.equal(built.diagnostics[0]?.pos?.file, manual.source);
  assert.equal(built.diagnostics[0]?.pos?.line, 1);
  const text = migrationProofCardJson(built.card) + JSON.stringify(built.diagnostics);
  assert.equal(text.includes("/Users/"), false);
});

test("a manual source that is not a relative path refuses the card with its recorded code", () => {
  const expected = fixture<Expected>("expected.json");
  const built = migrationProofCardOf(input(expected.refused.fixture));
  assert.equal(built.card, undefined);
  assert.deepEqual(built.diagnostics.map(({ id, severity }) => ({ id, severity })), [{ id: expected.refused.codes[0], severity: "error" }]);
  assert.equal(JSON.stringify(built.diagnostics).includes("/Users/"), false);
  const base = copy();
  for (const source of ["", "/abs/page.md", "a\\b.md", "C:/page.md", "a//b.md", "./page.md", "../page.md"]) {
    const unsafe: MigrationProofCardInput = {
      ...base,
      accuracy: {
        ...base.accuracy,
        files: base.accuracy.files.map((candidate, index) =>
          index === 0 ? { source, status: "manual", blocks: [{ line: 1, status: "manual", note: "fix it" }] } : candidate,
        ),
      },
    };
    assert.equal(migrationProofCardOf(unsafe).card, undefined, source);
  }
});

test("a manual file with no manual block is one unresolved item, and a clean report is complete", () => {
  const clean = copy();
  const file = clean.accuracy.files.find((candidate) => candidate.status === "manual");
  assert.ok(file !== undefined);
  const fileLevel: MigrationProofCardInput = {
    ...clean,
    accuracy: {
      ...clean.accuracy,
      files: clean.accuracy.files.map((candidate) =>
        candidate === file ? { ...candidate, blocks: [{ line: 1, status: "full" }] } : candidate,
      ),
    },
  };
  const built = migrationProofCardOf(fileLevel);
  assert.ok(built.card !== undefined);
  assert.deepEqual(built.card.unresolved, [{ source: file.source, line: 1, note: "needs a person" }]);
  assert.equal(built.card.complete, false);

  const migrated: MigrationProofCardInput = {
    ...clean,
    accuracy: { ...clean.accuracy, files: clean.accuracy.files.filter((candidate) => candidate.status !== "manual") },
    coverage: { ...clean.coverage, files: clean.coverage.files.filter((candidate) => candidate.source !== file.source) },
    public: clean.public.filter((path) => path !== file.source),
  };
  const done = migrationProofCardOf(migrated);
  assert.ok(done.card !== undefined);
  assert.equal(done.card.complete, true);
  assert.deepEqual(done.card.unresolved, []);
  assert.deepEqual(done.card.coverage.after, done.card.coverage.before);
});
