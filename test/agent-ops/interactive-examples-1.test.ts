/**
 * #1873: one versioned declaration names the entry, language, files, dependencies, runner, and fallback. An invalid
 * declaration is a positioned build diagnostic, not a silent skip.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { exampleSite, TRIANGLE_YAML } from "../interactive-examples-fixture.ts";

test("#1873 a valid declaration becomes the public renderer payload", async (t) => {
  const site = await exampleSite(t);
  const result = await site.run();
  assert.equal(result.diagnostics.filter(({ severity }) => severity === "error").length, 0);
  const example = await site.example();
  assert.ok(example);
  assert.equal(example.version, 1);
  assert.equal(example.name, "triangle");
  assert.equal(example.language, "typescript");
  assert.equal(example.entry, "src/main.ts");
  assert.deepEqual(example.files.map((file) => file.path), ["index.html", "src/main.ts"]);
  assert.deepEqual(example.dependencies, { three: "0.170.0" });
  assert.deepEqual(example.runtime, { name: "node", version: "24.0.0" });
  assert.match(example.files[1]!.url, /\/examples\/triangle\/[0-9a-f]{64}\/src\/main\.ts$/);
  assert.match(example.files[1]!.code, /console\.log\("triangle"\)/);
});

test("#1873 an invalid declaration is one positioned error and no payload", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("  version: 1", "  version: 2"),
  });
  const result = await site.run();
  const errors = result.diagnostics.filter(({ id }) => id === "example.invalid");
  assert.equal(errors.length, 1);
  for (const error of errors) {
    assert.equal(error.severity, "error");
    assert.equal(error.pos?.file, "index.md");
    assert.equal(error.pos?.line, 2, "the diagnostic points at the example key");
  }
  assert.equal(await site.example(), null);
});

test("#1873 a listed file that is missing is rejected with an actionable diagnostic", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("    - index.html", "    - index.html\n    - src/missing.ts"),
  });
  const result = await site.run();
  const error = result.diagnostics.find(({ id }) => id === "example.file");
  assert.ok(error);
  assert.match(error.message, /src\/missing\.ts/);
  assert.match(error.help ?? "", /Add the file/);
  assert.equal(await site.example(), null);
});
