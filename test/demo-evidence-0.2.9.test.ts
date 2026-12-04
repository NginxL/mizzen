/**
 * The demo evidence map: all nine demo stages name shipped acceptance ids and committed tests, and every id and file
 * it names exists in the 0.2.9 ledger and the checkout. A renamed or missing proof fails here before the demo runs.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const evidence = read("docs/demo-evidence-0.2.9.md");
const ledger = read("docs/acceptance-ledger-0.2.9.md");
const files = [...evidence.matchAll(/`(test\/agent-ops\/[a-z0-9-]+\.test\.ts)`/g)].map((match) => match[1]!);
const ids = [...evidence.matchAll(/`(acc-029-[a-z0-9-]+-\d+)`/g)].map((match) => match[1]!);
const stages = [...evidence.matchAll(/^\| (\d)\. /gm)].map((match) => Number(match[1]));

test("the demo evidence covers all nine stages", () => {
  assert.deepEqual(stages, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(ids.length >= 9, "each stage names at least one acceptance id");
  assert.ok(files.length >= 9, "each stage names at least one committed test");
});

test("every named acceptance id and test exists in the 0.2.9 ledger and the checkout", () => {
  for (const id of new Set(ids)) assert.ok(ledger.includes(`\`${id}\``), `${id} is not in the acceptance ledger`);
  for (const file of new Set(files)) {
    assert.ok(ledger.includes(`\`${file}\``), `${file} is not in the acceptance ledger`);
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `${file} is missing`);
  }
});

test("the evidence names the post-publication record fields", () => {
  for (const field of ["candidate commit", "Node version", "SHA-256", "recording", "receipts"]) {
    assert.ok(evidence.includes(field), `the evidence does not name ${field}`);
  }
  assert.match(evidence, /@velella\/mizzen@0\.2\.9/);
});
