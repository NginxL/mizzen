// acc-social-theme-template: a theme ships social templates and presets, and the same case the release gate runs passes.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CASES } from "../../scripts/acceptance/cases.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

test("the release scope names acc-social-theme-template under epic 1461 and the catalog has it", () => {
  assert.ok(CASES.some((entry) => entry.id === "acc-social-theme-template"));
  const scope = JSON.parse(readFileSync(`${ROOT}/release/scope.json`, "utf8")) as { features: { case?: string; epic?: number }[] };
  assert.ok(scope.features.some((feature) => feature.case === "acc-social-theme-template" && feature.epic === 1461));
});

test("the acceptance case passes against this checkout's CLI", () => {
  const result = spawnSync(process.execPath, ["scripts/acceptance.ts", "--mizzen", "bin/mizzen.ts", "--case", "acc-social-theme-template"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /`acc-social-theme-template` \| pass/);
});
