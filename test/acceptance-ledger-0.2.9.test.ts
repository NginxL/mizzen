/**
 * The 0.2.9 acceptance ledger: 190 shipped features, each with a stable acceptance id and a committed test. This
 * check fails closed when a row is missing, duplicated, deferred without a reason, or names a test that is not in the
 * checkout, so a release claim can only point at a result that exists.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const ledger = read("docs/acceptance-ledger-0.2.9.md");
const ROW = /^\| `(029-[a-z0-9-]+-\d+)` [^|]* \| \[#(\d+)\]\(https:\/\/github\.com\/velella-sh\/mizzen\/issues\/(\d+)\) \| `([^`]+)` \| `(test\/[A-Za-z0-9_./-]+\.test\.ts)` \| (shipped|deferred)(?: \| ([^|]*))? \|$/;

interface Row {
  readonly key: string;
  readonly issue: number;
  readonly id: string;
  readonly file: string;
  readonly status: string;
  readonly reason?: string;
}

const rows: Row[] = ledger.split("\n").flatMap((line) => {
  const match = ROW.exec(line);
  return match === null ? [] : [{
    key: match[1]!,
    issue: Number(match[2]),
    id: match[4]!,
    file: match[5]!,
    status: match[6]!,
    ...(match[7] === undefined ? {} : { reason: match[7].trim() }),
  }];
});

test("the ledger maps all 190 feature issues, each once, to a committed test", () => {
  assert.equal(rows.length, 190);
  assert.equal(new Set(rows.map((row) => row.key)).size, 190, "a feature key appears twice");
  assert.equal(new Set(rows.map((row) => row.issue)).size, 190, "an issue appears twice");
  for (const row of rows) {
    assert.equal(row.id, `acc-${row.key}`, `${row.key} has another acceptance id`);
    assert.ok(row.file.startsWith("test/agent-ops/"), `${row.key} names a test outside test/agent-ops`);
    assert.ok(existsSync(new URL(`../${row.file}`, import.meta.url)), `${row.key} names a missing test ${row.file}`);
  }
});

test("every row is shipped or deferred with a reason, and every epic count adds up to 190", () => {
  for (const row of rows) {
    assert.equal(row.status, "shipped", `${row.key} is not shipped`);
    assert.equal(row.reason, undefined, `${row.key} is shipped but carries a deferral reason`);
  }
  const counts = [...ledger.matchAll(/^\| [^|]+ \(`([a-z0-9-]+)`\) \| (\d+) \|$/gm)].map((match) => Number(match[2]));
  assert.equal(counts.length, 19);
  assert.equal(counts.reduce((sum, count) => sum + count, 0), 190);
  assert.match(ledger, /\*\*Total\*\* \| \*\*190\*\*/);
});
