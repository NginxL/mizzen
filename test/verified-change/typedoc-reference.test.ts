import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateScope, type Scope } from "../../scripts/acceptance.ts";
import { CASES } from "../../scripts/acceptance/cases.ts";
import { readTypeDoc } from "../../src/api-reference/typedoc.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const id = "acc-030-typedoc-reference";

test(`${id} runs through the compiled package and records its result in the release gate`, () => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-typedoc-package-"));
  try {
    execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", join(root, "tsconfig.build.json"), "--outDir", join(dir, "dist")]);
    for (const path of ["package.json", "bin", "schema"]) cpSync(join(root, path), join(dir, path), { recursive: true });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "junction");
    const observed = JSON.parse(execFileSync(process.execPath, [
      join(root, "scripts/acceptance.ts"), "--case", id, "--mizzen", join(dir, "bin/mizzen.js"), "--json",
    ], { encoding: "utf8" }));
    assert.deepEqual(observed.problems, []);
    assert.equal(observed.cases.length, 1);
    assert.equal(observed.cases[0].id, id);
    assert.equal(observed.cases[0].ok, true);
    assert.match(observed.cases[0].detail, /signature diff.*src\/codec\.ts:12:2.*typedoc\.link.*typedoc\.version at invalid\.json:4:5/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the release scope requires a registered typedoc case", () => {
  const scope = JSON.parse(readFileSync(join(root, "release/scope.json"), "utf8")) as Scope;
  const cases = CASES.map((entry) => entry.id);
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  assert.ok(validateScope(scope, cases.filter((entry) => entry !== id), changelog).includes(`typedoc-reference: unknown case ${id}`));
  assert.ok(validateScope({ ...scope, features: scope.features.filter((entry) => entry.case !== id) }, cases, changelog).includes(`case ${id}: no shipped feature runs it`));
});

test("invalid typedoc snapshots fail atomically and unsupported kinds emit warnings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-typedoc-input-"));
  const original = readFileSync(new URL("../fixtures/verified-change/typedoc-reference/before.json", import.meta.url), "utf8");
  const file = "typedoc.json";
  try {
    const cases = [
      [original.replace('"version": 1', '"version": 1, "version": 1'), "typedoc.json"],
      [original.replace('"schemaVersion": "2.0"', '"schemaVersion": "1.0"'), "typedoc.version"],
      [original.replace('"kind": 1,', '"kind": 2,'), "typedoc.input"],
      [original.replace('"fileName": "src/codec.ts", "line": 3', '"fileName": "src/codec.ts", "line": 0'), "typedoc.item"],
      [original.replace('"name": "JsonCodec",\n            "kind": 128', '"name": "Codec",\n            "kind": 256'), "typedoc.duplicate"],
    ];
    for (const [text, code] of cases) {
      writeFileSync(join(dir, file), text!);
      const result = await readTypeDoc(dir, file);
      assert.equal(result.snapshot, undefined);
      assert.equal(result.diagnostics.find(({ id }) => id === code)?.pos?.file, file);
    }
    const missing = await readTypeDoc(dir, "missing.json");
    assert.equal(missing.diagnostics[0]?.id, "typedoc.input");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
