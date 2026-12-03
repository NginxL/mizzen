/**
 * #1878: only the allowed example files and assets are published, at stable content-addressed URLs, and a path that
 * leaves the example folder or names a credential is refused with an actionable diagnostic.
 */
import assert from "node:assert/strict";
import { readFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { exampleSite, TRIANGLE_YAML } from "../interactive-examples-fixture.ts";

test("#1878 every allowed file is published at a hashed URL, and no other file is", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("  fallback: A triangle drawn on a canvas.", "  fallback: A triangle drawn on a canvas.\n  embeds: [stackblitz, codesandbox]"),
  });
  await site.run();
  const example = await site.example();
  assert.ok(example);
  for (const file of example.files) {
    const relative = file.url.replace(/^\//, "");
    assert.equal(await readFile(join(site.out, relative), "utf8"), file.code);
    assert.match(relative, new RegExp(`^examples/triangle/${file.sha256}/`));
  }
  const report = JSON.parse(await readFile(join(site.out, "interactive-examples.json"), "utf8")) as {
    version: number;
    examples: Array<{ name: string; files: Array<{ path: string; sha256: string }>; manifests: Record<string, string> }>;
  };
  assert.equal(report.version, 1);
  assert.equal(report.examples.length, 1);
  assert.equal(report.examples[0]?.name, "triangle");
  assert.deepEqual(report.examples[0]?.files.map((file) => file.path), ["index.html", "src/main.ts"]);

  const stackblitz = await readFile(join(site.out, "examples/triangle/stackblitz.json"), "utf8");
  const codesandbox = await readFile(join(site.out, "examples/triangle/codesandbox.json"), "utf8");
  for (const manifest of [stackblitz, codesandbox]) {
    assert.doesNotMatch(manifest, /PRIVATE_TOKEN|private\.txt|notes\.md/);
  }
});

test("#1878 a path that leaves the example folder is refused", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("    - index.html", "    - index.html\n    - ../outside.txt"),
  });
  const result = await site.run();
  const error = result.diagnostics.find(({ id }) => id === "example.invalid");
  assert.ok(error);
  assert.match(error.message, /is not a scoped relative path/);
  assert.match(error.help ?? "", /inside the example folder/);
  assert.equal(await site.example(), null);
});

test("#1878 a symlink is refused instead of published", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("    - index.html", "    - index.html\n    - linked.ts"),
  });
  await symlink(join(site.root, "_examples/triangle/private.txt"), join(site.root, "_examples/triangle/linked.ts"));
  const result = await site.run();
  const error = result.diagnostics.find(({ id }) => id === "example.file");
  assert.ok(error);
  assert.match(error.message, /linked\.ts.*not a regular file/);
  assert.equal(await site.example(), null);
});
