import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { dataFetch } from "../../src/cli/data.ts";
import { loadConfig } from "../../src/config/load.ts";
import { loadCollections } from "../../src/data/collections.ts";

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "records-path-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const REGISTRY = ['{', '  "ecosystem": "npm",', '  "rules": [', '    { "id": "a", "title": "A" },', '    { "id": "b", "title": "B" },', '    { "id": "c", "title": "C" }', '  ]', '}', ''].join("\n");

const PACKAGE = {
  "node_modules/registry/package.json": '{"name":"registry","version":"1.0.0"}',
  "node_modules/registry/rules.json": REGISTRY,
};

test("an npm JSON file gives one record per rule, at the line of the rule in the file", async () => {
  const root = tree({
    ...PACKAGE,
    "mizzen.yml": "collections:\n  rules:\n    source: npm:registry/rules.json\n    records: rules\n",
  });
  try {
    assert.equal((await dataFetch({ root })).code, 0);
    const { config } = loadConfig(root);
    const result = await loadCollections({ root, config });
    assert.deepEqual(result.diagnostics, []);
    const records = result.collections["rules"]!.records;
    assert.deepEqual(records.map((record) => record.id), ["a", "b", "c"]);
    assert.deepEqual(records.map((record) => record.position.startLine), [4, 5, 6]);
    assert.equal(records[1]!.position.file, "node_modules/registry/rules.json");
    assert.equal(records[1]!.fieldPositions["title"]!.startLine, 5);
    assert.equal(records[1]!.fields["title"], "B");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a local YAML file reads a nested mapping of id to record through a dotted path", async () => {
  const root = tree({
    "mizzen.yml": "collections:\n  items:\n    source: _data/items.yml\n    records: registry.items\n",
    "_data/items.yml": "registry:\n  version: 3\n  items:\n    one:\n      name: One\n    two:\n      name: Two\n",
  });
  try {
    const { config } = loadConfig(root);
    const result = await loadCollections({ root, config });
    assert.deepEqual(result.diagnostics, []);
    const records = result.collections["items"]!.records;
    assert.deepEqual(records.map((record) => record.id), ["one", "two"]);
    assert.equal(records[1]!.position.startLine, 7);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a path that does not reach an array or mapping is data.records-path at the deepest key that exists", async () => {
  const root = tree({
    "mizzen.yml": "collections:\n  a:\n    source: _data/a.yml\n    records: registry.missing\n  b:\n    source: _data/a.yml\n    records: registry.version\n  c:\n    source: _data/a.yml\n    records: nothing.here\n",
    "_data/a.yml": "registry:\n  version: 3\n  items: []\n",
  });
  try {
    const { config } = loadConfig(root);
    const result = await loadCollections({ root, config });
    const found = result.diagnostics.filter((diagnostic) => diagnostic.id === "data.records-path");
    assert.equal(found.length, 3);
    assert.equal(found[0]!.pos?.file, "_data/a.yml");
    assert.equal(found[0]!.pos?.line, 1, "the deepest key that exists is registry");
    assert.equal(found[1]!.pos?.line, 2, "version is a scalar");
    assert.equal(found[2]!.pos?.line, 1, "no key exists, so the root");
    assert.deepEqual(Object.keys(result.collections), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("records on a CSV file is a data.records-path error", async () => {
  const root = tree({
    "mizzen.yml": "collections:\n  rows:\n    source: _data/rows.csv\n    records: rows\n",
    "_data/rows.csv": "id,name\na,A\n",
  });
  try {
    const { config } = loadConfig(root);
    const result = await loadCollections({ root, config });
    assert.equal(result.diagnostics.some((diagnostic) => diagnostic.id === "data.records-path"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
