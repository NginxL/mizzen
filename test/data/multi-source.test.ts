import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dataFetch } from "../../src/cli/data.ts";
import { loadConfig } from "../../src/config/load.ts";
import { loadCollections } from "../../src/data/collections.ts";
import { build } from "../../src/pipeline/build.ts";

const THEME = fileURLToPath(new URL("../../../lateen", import.meta.url));

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "multi-source-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const file = (tag: string, ...ids: string[]): string =>
  `${JSON.stringify({ rules: ids.map((id) => ({ id, title: `Rule ${id}`, tag })) }, null, 2)}\n`;

const files = (second: string): Record<string, string> => ({
  "node_modules/registry/package.json": '{"name":"registry","version":"1.0.0"}',
  "node_modules/registry/one.json": file("x", "a", "b"),
  "node_modules/registry/two.json": second,
  "mizzen.yml":
    "title: Rules\nlang: en\nurl: https://example.com\ncollections:\n  rules:\n    source: [npm:registry/one.json, npm:registry/two.json]\n    records: rules\n    template: _templates/rule.md\n    permalink: /rules/{id}/\n",
  "_templates/rule.md": '---\ntitle: "{title}"\nlayout: doc\n---\n# :field[title]\n\nTag: :field[tag]\n',
  "index.md": "---\ntitle: Rules\n---\n# Rules\n",
});

test("two npm files make one collection, each record at its own file and line", async () => {
  const root = tree(files(file("x", "c", "d")));
  try {
    assert.equal((await dataFetch({ root })).code, 0);
    const result = await loadCollections({ root, config: loadConfig(root).config });
    assert.deepEqual(result.diagnostics, []);
    const records = result.collections["rules"]!.records;
    assert.deepEqual(records.map((record) => record.id), ["a", "b", "c", "d"]);
    assert.deepEqual(records.map((record) => record.position.file.split("/").pop()), ["one.json", "one.json", "two.json", "two.json"]);
    assert.equal(records[3]!.position.startLine, 8);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an id in two files is an error that names both positions", async () => {
  const root = tree(files(file("x", "b", "d")));
  try {
    assert.equal((await dataFetch({ root })).code, 0);
    const result = await loadCollections({ root, config: loadConfig(root).config });
    const duplicate = result.diagnostics.find((finding) => finding.id === "data.duplicate-id");
    assert.ok(duplicate !== undefined);
    assert.equal(duplicate.severity, "error");
    assert.match(duplicate.message, /one\.json:8/);
    assert.match(duplicate.message, /two\.json:3/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("editing one local file re-renders only its records on a warm build", async () => {
  const root = tree({
    ...files(file("x", "c", "d")),
    "_data/one.json": file("x", "a", "b"),
    "_data/two.json": file("x", "c", "d"),
    "mizzen.yml":
      "title: Rules\nlang: en\nurl: https://example.com\ncollections:\n  rules:\n    source: [_data/one.json, _data/two.json]\n    records: rules\n    template: _templates/rule.md\n    permalink: /rules/{id}/\n",
  });
  const parent = mkdtempSync(join(tmpdir(), "multi-source-out-"));
  try {
    const base = { root, out: join(parent, "site"), themeRoot: THEME, defaultLayout: "doc", cache: true, cacheDir: join(parent, "cache") };
    const cold = await build(base);
    assert.equal(cold.cachedPages, 0);
    assert.equal((await build(base)).renderedPages, 0, "an unchanged site renders nothing");

    writeFileSync(join(root, "_data/two.json"), file("changed", "c", "d"));
    const warm = await build(base);
    assert.equal(warm.renderedPages, 2, "the two records of the edited file render");
    assert.ok(warm.cachedPages >= 3, `reused ${warm.cachedPages}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(parent, { recursive: true, force: true });
  }
});
