import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const pin = (name: string): string => {
  const workflow = parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8")) as { env?: Record<string, string> };
  const version = workflow.env?.LATEEN_VERSION;
  assert.ok(version !== undefined, `${name}.yml sets LATEEN_VERSION`);
  return version;
};

test("the benchmark and release workflows pin the same released theme version, never a moving branch", () => {
  const benchmark = pin("benchmark");
  const release = pin("release");
  assert.equal(benchmark, release, `benchmark.yml pins ${benchmark} but release.yml pins ${release}`);
  assert.match(release, /^\d+\.\d+\.\d+$/, "a released version, not a branch or a range");
});
