import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { run } from "../../scripts/acceptance.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

test("acc-030-jupyter-notebooks: the installed CLI builds a notebook from saved data", async (t) => {
  const work = mkdtempSync(join(tmpdir(), "jupyter-acceptance-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const installed = join(work, "node_modules", "@velella", "mizzen");
  mkdirSync(installed, { recursive: true });
  for (const path of ["package.json", "schema"]) cpSync(join(ROOT, path), join(installed, path), { recursive: true });
  mkdirSync(join(installed, "bin"));
  const cli = join(installed, "bin", "mizzen.js");
  cpSync(join(ROOT, "bin", "mizzen.js"), cli);
  symlinkSync(join(ROOT, "node_modules"), join(installed, "node_modules"), "junction");
  execFileSync(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"),
    "-p", join(ROOT, "tsconfig.build.json"), "--outDir", join(installed, "dist")], { cwd: ROOT, stdio: "pipe" });

  const version = spawnSync(process.execPath, ["--input-type=module", "-e",
    'import { JUPYTER_IMPORT_VERSION } from "@velella/mizzen/contracts"; console.log(JUPYTER_IMPORT_VERSION);'],
  { cwd: work, encoding: "utf8" });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), "1");
  assert.equal(await run(["--mizzen", cli, "--case", "acc-030-jupyter-notebooks", "--json"]), 0);
});
