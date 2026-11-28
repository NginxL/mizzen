import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("CI, benchmark, Pages, and release check out the same Lateen release commit", () => {
  const pins = new Set<string>();
  for (const name of ["ci", "benchmark", "deploy-site", "release"]) {
    const workflow = readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");
    const checkouts = [...workflow.matchAll(/repository: velella-sh\/lateen\n[ \t]+ref: ([^\n]+)/g)];
    assert.ok(checkouts.length > 0, `${name}.yml checks out Lateen`);
    for (const [, ref] of checkouts) {
      assert.match(ref!, /^[0-9a-f]{40} # v\d+\.\d+\.\d+$/, name);
      pins.add(ref!);
    }
  }
  assert.equal(pins.size, 1, `Lateen checkout pins differ: ${[...pins].join(", ")}`);
});
