import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateScope, type Scope } from "../../scripts/acceptance.ts";
import { CASES } from "../../scripts/acceptance/cases.ts";
import { readRustdoc } from "../../src/api-reference/rustdoc.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const id = "acc-030-rustdoc-reference";

test(`${id} runs through the compiled package and records its result in the release gate`, () => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-rustdoc-package-"));
  try {
    execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", join(root, "tsconfig.build.json"), "--outDir", join(dir, "dist")]);
    for (const path of ["package.json", "bin", "schema"]) cpSync(join(root, path), join(dir, path), { recursive: true });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "junction");
    const observed = JSON.parse(execFileSync(process.execPath, [
      join(root, "scripts/acceptance.ts"), "--case", id, "--mizzen", join(dir, "bin/mizzen.js"), "--json",
    ], { encoding: "utf8" }));
    assert.deepEqual(observed.problems, []);
    assert.deepEqual(observed.cases, [{ id, ok: true, detail: "symbol:rustdoc:function:widget::io::legacy removed at its original reference URL; rustdoc.version at invalid.json:5:5" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the release scope requires a registered rustdoc case", () => {
  const scope = JSON.parse(readFileSync(join(root, "release/scope.json"), "utf8")) as Scope;
  const cases = CASES.map((entry) => entry.id);
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  assert.ok(validateScope(scope, cases.filter((entry) => entry !== id), changelog).includes(`rustdoc-reference: unknown case ${id}`));
  assert.ok(validateScope({ ...scope, features: scope.features.filter((entry) => entry.case !== id) }, cases, changelog).includes(`case ${id}: no shipped feature runs it`));
});

test("invalid snapshots fail atomically and unresolved links keep their labels", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-rustdoc-input-"));
  const original = readFileSync(new URL("../fixtures/verified-change/rustdoc-reference/after.json", import.meta.url), "utf8");
  const file = "crate.json";
  try {
    const cases = [
      [original.replace('"version": 1', '"version": 1, "version": 1'), "rustdoc.json"],
      [original.replace('"alloc", "fast"', '"alloc", "alloc"'), "rustdoc.features"],
      [original.replace('"includes_private": false', '"includes_private": true'), "rustdoc.input"],
      [original.replace('"Read": 7', '"Read": "bad"'), "rustdoc.item"],
      [original.replace('"widget", "io", "Read"', '"widget", "/Read"'), "rustdoc.item"],
      [original.replace('"docs": "A reader."', '"docs": false'), "rustdoc.item"],
    ];
    for (const [text, code] of cases) {
      writeFileSync(join(dir, file), text!);
      const result = await readRustdoc(dir, file);
      assert.equal(result.snapshot, undefined);
      assert.equal(result.diagnostics.find(({ id }) => id === code)?.pos?.file, file);
    }
    writeFileSync(join(dir, file), original.replace('"Read": 7', '"Read": 99'));
    const unresolved = await readRustdoc(dir, file);
    assert.deepEqual(unresolved.snapshot?.items.find(({ name }) => name === "widget::io")?.links, [{ label: "Read" }]);
    assert.equal(unresolved.diagnostics.find(({ id }) => id === "rustdoc.link")?.severity, "warning");
    const missing = await readRustdoc(dir, "missing.json");
    assert.equal(missing.diagnostics[0]?.id, "rustdoc.input");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
