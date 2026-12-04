import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { algoliaIndexMigration } from "../../scripts/acceptance/algolia-index-migration.ts";
import { validateScope, type Scope } from "../../scripts/acceptance.ts";
import { algoliaMigration } from "../../src/import/algolia.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("acc-030-algolia-index-migration runs against the compiled package CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-algolia-"));
  try {
    const installed = join(dir, "package");
    execFileSync(process.execPath, [
      join(root, "node_modules", "typescript", "bin", "tsc"), "-p", join(root, "tsconfig.build.json"),
      "--outDir", join(installed, "dist"),
    ]);
    for (const path of ["package.json", "bin", "schema"]) {
      cpSync(join(root, path), join(installed, path), { recursive: true });
    }
    symlinkSync(join(root, "node_modules"), join(installed, "node_modules"), "junction");
    const scenario = join(dir, "scenario");
    mkdirSync(scenario);
    algoliaIndexMigration.run({
      dir: scenario,
      mizzen(args, cwd) {
        const result = spawnSync(process.execPath, [join(installed, "bin", "mizzen.js"), ...args], { cwd, encoding: "utf8" });
        if (result.error !== undefined) throw result.error;
        return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
      },
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("the release gate rejects a missing Algolia acceptance case or ledger entry", () => {
  const id = "acc-030-algolia-index-migration";
  const feature = { id: "algolia-index-migration", title: "Algolia migration", status: "shipped", case: id } as const;
  const scope: Scope = { version: "0.3.0", features: [feature] };
  assert.deepEqual(validateScope(scope, [id], ""), []);
  assert.deepEqual(validateScope(scope, [], ""), [`${feature.id}: unknown case ${id}`]);
  assert.ok(validateScope({ ...scope, features: [] }, [id], "").includes(`case ${id}: no shipped feature runs it`));
});

test("empty exports remove all stale IDs, and invalid or unrelated exports produce no artifact", () => {
  const first = algoliaMigration(JSON.stringify({
    version: 1, index: "docs", records: [{ objectID: "intro", url: "/intro/", title: "Introduction" }],
  })).artifact;
  assert.ok(first);
  assert.equal(first.search.documents[0]?.lang, "und");
  const previous = JSON.stringify(first);
  const empty = algoliaMigration('{"version":1,"index":"docs","records":[]}', previous);
  assert.deepEqual(empty.diagnostics, []);
  assert.deepEqual(empty.artifact?.search.documents, []);
  assert.deepEqual(empty.artifact?.manifest.deleted, ["intro"]);
  const cases = [
    ['{"version":1,"index":"other","records":[]}', "algolia.previous"],
    ['{"version":2,"index":"docs","records":[]}', "algolia.version"],
    ['{"version":1,"index":"docs","records":{"page":1}}', "algolia.export"],
    ['{"version":1,"index":"docs","records":[],"records":[]}', "algolia.json"],
    ['{\n  "records": [oops]\n}', "algolia.json"],
    ['{"version":1,"index":"docs","records":[null]}', "algolia.record"],
  ] as const;
  for (const [source, diagnostic] of cases) {
    const result = algoliaMigration(source, previous);
    assert.equal(result.artifact, undefined, source);
    assert.equal(result.diagnostics[0]?.id, diagnostic, source);
    assert.equal(result.diagnostics[0]?.pos?.file, diagnostic === "algolia.previous" ? "search-migration.json" : "algolia.json");
  }
});
