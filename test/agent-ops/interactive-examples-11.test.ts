/**
 * #1877/#1878: a lock file that cannot be read is one actionable diagnostic, and a binary file or a private key is
 * refused before anything is published.
 */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { INTERACTIVE_LOCK_FILE } from "../../src/examples/interactive.ts";
import { exampleSite, TRIANGLE_YAML } from "../interactive-examples-fixture.ts";

test("a lock that is not JSON is one diagnostic, not a crash", async (t) => {
  const site = await exampleSite(t, { lock: false });
  await writeFile(join(site.root, INTERACTIVE_LOCK_FILE), "{not json");
  const result = await site.run();
  const error = result.diagnostics.find(({ id }) => id === "example.unlocked");
  assert.ok(error);
  assert.match(error.message, /Cannot read \.mizzen-interactive\.json/);
});

test("a lock with a malformed entry is refused", async (t) => {
  const site = await exampleSite(t, { lock: false });
  await writeFile(join(site.root, INTERACTIVE_LOCK_FILE), JSON.stringify({ version: 1, examples: { "Bad Name": {} } }));
  const result = await site.run();
  const error = result.diagnostics.find(({ id }) => id === "example.unlocked");
  assert.ok(error);
  assert.match(error.message, /"Bad Name" is malformed/);
});

test("a binary file is refused instead of published", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("    - index.html", "    - index.html\n    - blob.bin"),
    files: { "_examples/triangle/blob.bin": "a\u0000b" },
  });
  const result = await site.run();
  const error = result.diagnostics.find(({ id }) => id === "example.file");
  assert.ok(error);
  assert.match(error.message, /blob\.bin.*binary/);
  assert.equal(await site.example(), null);
});

test("a file that carries a private key is refused instead of published", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("    - index.html", "    - index.html\n    - key.ts"),
    files: { "_examples/triangle/key.ts": "const key = `-----BEGIN PRIVATE KEY-----`;\n" },
  });
  const result = await site.run();
  const error = result.diagnostics.find(({ id }) => id === "example.file");
  assert.ok(error);
  assert.match(error.message, /key\.ts.*private key/);
  assert.equal(await site.example(), null);
});
