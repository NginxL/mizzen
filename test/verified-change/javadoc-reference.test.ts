import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateScope, type Scope } from "../../scripts/acceptance.ts";
import { CASES } from "../../scripts/acceptance/cases.ts";
import { readJavadoc } from "../../src/api-reference/javadoc.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const id = "acc-030-javadoc-reference";

test(`${id} runs through the compiled package and records its result in the release gate`, () => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-javadoc-package-"));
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
    assert.match(observed.cases[0].detail, /overloads distinct.*javadoc\.link.*javadoc\.version at invalid\.json:4:5/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the release scope requires a registered javadoc case", () => {
  const scope = JSON.parse(readFileSync(join(root, "release/scope.json"), "utf8")) as Scope;
  const cases = CASES.map((entry) => entry.id);
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  assert.ok(validateScope(scope, cases.filter((entry) => entry !== id), changelog).includes(`javadoc-reference: unknown case ${id}`));
  assert.ok(validateScope({ ...scope, features: scope.features.filter((entry) => entry.case !== id) }, cases, changelog).includes(`case ${id}: no shipped feature runs it`));
});

test("invalid javadoc snapshots fail atomically and unresolved links keep their labels", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-javadoc-input-"));
  const original = readFileSync(new URL("../fixtures/verified-change/javadoc-reference/snapshot.json", import.meta.url), "utf8");
  const file = "javadoc.json";
  try {
    const cases = [
      [original.replace('"version": 1', '"version": 1, "version": 1'), "javadoc.json"],
      [original.replace('"spec": 24', '"spec": 16'), "javadoc.version"],
      [original.replace('"packages": [', '"packages": "bad", "ignored": ['), "javadoc.input"],
      [original.replace('"docs": "Encodes text."', '"docs": false'), "javadoc.item"],
      [original.replace('"parameters": ["byte[]"]', '"parameters": ["java.lang.String"]'), "javadoc.duplicate"],
    ];
    for (const [text, code] of cases) {
      writeFileSync(join(dir, file), text!);
      const result = await readJavadoc(dir, file);
      assert.equal(result.snapshot, undefined);
      assert.equal(result.diagnostics.find(({ id }) => id === code)?.pos?.file, file);
    }
    writeFileSync(join(dir, file), original.replace('"tag": "since"', '"tag": "apiNote"'));
    const unsupportedTag = await readJavadoc(dir, file);
    assert.ok(unsupportedTag.diagnostics.some(({ id, severity }) => id === "javadoc.unsupported" && severity === "warning"));
    const missing = await readJavadoc(dir, "missing.json");
    assert.equal(missing.diagnostics[0]?.id, "javadoc.input");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
