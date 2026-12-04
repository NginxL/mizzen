import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CASES } from "../../scripts/acceptance/cases.ts";
import { parseScope, validateScope } from "../../scripts/acceptance.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const id = "acc-030-translation-review";

test("the translation review case must be registered and selected by the release gate", () => {
  const { scope } = parseScope(readFileSync(join(root, "release/scope.json"), "utf8"));
  assert.ok(scope);
  const ids = CASES.map((entry) => entry.id);
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  assert.ok(ids.includes(id));
  assert.ok(scope.features.some((feature) => feature.case === id && feature.status === "shipped"));
  assert.ok(validateScope(scope, ids.filter((caseId) => caseId !== id), changelog).some((problem) => problem.includes(`unknown case ${id}`)));
  const unrun = { ...scope, features: scope.features.filter((feature) => feature.case !== id) };
  assert.ok(validateScope(unrun, ids, changelog).includes(`case ${id}: no shipped feature runs it`));
});

test("the translation review acceptance case records its observed outcome", () => {
  const result = execFileSync(process.execPath, [
    "scripts/acceptance.ts", "--mizzen", "bin/mizzen.ts", "--case", id, "--json",
  ], { cwd: root, encoding: "utf8" });
  const { cases, problems } = JSON.parse(result);
  assert.deepEqual(problems, []);
  assert.deepEqual(cases, [{
    id,
    ok: true,
    detail: "fr: verified → stale; fr-CA: fallback to fr (stale); malformed review: fr/lantern.md:3:1",
  }]);
});
