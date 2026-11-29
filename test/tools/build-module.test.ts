import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { buildToolModule, toolFolderName } from "../../src/tools/build-module.ts";

/** A temporary site root holding the given files; the site source is its `site` folder. */
function site(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "tool-build-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** Builds `site/tool/tool.ts` of a root. */
function build(root: string, module = "tool/tool.ts", base = "/sample") {
  return buildToolModule({ root, source: join(root, "site"), module, base });
}

const PACKAGE = {
  "node_modules/esm-lib/package.json": JSON.stringify({
    name: "esm-lib",
    type: "module",
    exports: { ".": { node: "./node.js", import: "./index.js" }, "./extra": "./extra.js" },
  }),
  "node_modules/esm-lib/index.js": 'import { extra } from "./extra.js";\nexport const double = (n) => n * 2 + extra;\n',
  "node_modules/esm-lib/extra.js": "export const extra = 0;\n",
  "node_modules/esm-lib/node.js": 'throw new Error("not for browsers");\n',
};

const ENTRY = `import { double } from "esm-lib";
import { label } from "./util.ts";
import rules from "../data/rules.json" with { type: "json" };
export default { contractVersion: 1, name: label, inputs: ["paste"], run: async () => ({ status: "ok", message: String(double(rules.n)), records: [] }) };
`;

test("a relative file plus an ESM package build into a graph Node can import", async () => {
  const root = site({
    ...PACKAGE,
    "site/tool/tool.ts": ENTRY,
    "site/tool/util.ts": "export const label: string = 'demo';\n",
    "site/data/rules.json": '{ "n": 4 }\n',
  });
  const out = mkdtempSync(join(tmpdir(), "tool-out-"));
  try {
    const built = await build(root);
    assert.deepEqual(built.diagnostics, []);
    assert.match(built.entry, /^assets\/tools\/tool-tool\/tool\.[0-9a-f]{10}\.js$/);
    assert.equal(built.url, `/sample/${built.entry}`);
    for (const path of built.files.keys()) assert.match(path, /\.[0-9a-f]{10}\.(js|json)$/);
    assert.ok([...built.files.keys()].some((path) => path.includes("esm-lib-index.")), "the package file is copied under a name that shows the package");
    assert.ok([...built.files.keys()].every((path) => !path.includes("node.")), "the node condition is not matched");
    for (const [path, text] of built.files) {
      mkdirSync(dirname(join(out, path)), { recursive: true });
      writeFileSync(join(out, path), text);
    }
    const loaded = (await import(pathToFileURL(join(out, built.entry)).href)) as { default: { name: string; run: () => Promise<{ message: string }> } };
    assert.equal(loaded.default.name, "demo");
    assert.equal((await loaded.default.run()).message, "8");
    assert.ok(built.bytes > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test("two builds give identical bytes and names", async () => {
  const root = site({ ...PACKAGE, "site/tool/tool.ts": ENTRY, "site/tool/util.ts": "export const label = 'demo';\n", "site/data/rules.json": '{ "n": 4 }\n' });
  try {
    const a = await build(root);
    const b = await build(root);
    assert.deepEqual([...a.files], [...b.files]);
    assert.equal(a.hash, b.hash);
    assert.deepEqual([...a.files.keys()], [...a.files.keys()].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a change to a leaf file changes the names above it", async () => {
  const root = site({ "site/tool/tool.ts": 'import { a } from "./a.ts";\nexport default a;\n', "site/tool/a.ts": "export const a = 1;\n" });
  try {
    const before = await build(root);
    writeFileSync(join(root, "site/tool/a.ts"), "export const a = 2;\n");
    const after = await build(root);
    assert.notEqual(before.entry, after.entry);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a CommonJS package is refused and the diagnostic names the importer and the specifier", async () => {
  const root = site({
    "node_modules/cjs-lib/package.json": JSON.stringify({ name: "cjs-lib", main: "index.js" }),
    "node_modules/cjs-lib/index.js": "module.exports = { a: 1 };\n",
    "site/tool/tool.ts": 'import lib from "cjs-lib";\nexport default lib;\n',
  });
  try {
    const built = await build(root);
    assert.equal(built.files.size, 0);
    assert.deepEqual(built.diagnostics.map((d) => d.id), ["tool.import-commonjs"]);
    assert.match(built.diagnostics[0]!.message, /node_modules\/cjs-lib\/index\.js/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a node: import is refused with the importer and the specifier", async () => {
  const root = site({ "site/tool/tool.ts": 'import { readFileSync } from "node:fs";\nexport default readFileSync;\n' });
  try {
    const built = await build(root);
    assert.deepEqual(built.diagnostics.map((d) => d.id), ["tool.import-node"]);
    assert.match(built.diagnostics[0]!.message, /site\/tool\/tool\.ts.*node:fs/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("JSON needs an import attribute, and an escaping path is refused", async () => {
  const root = site({
    "site/data/rules.json": "{}\n",
    "outside.ts": "export const x = 1;\n",
    "site/tool/json.ts": 'import rules from "../data/rules.json";\nexport default rules;\n',
    "site/tool/escape.ts": 'import { x } from "../../outside.ts";\nexport default x;\n',
    "site/tool/missing.ts": 'import { x } from "./nope.ts";\nexport default x;\n',
    "site/tool/absent.ts": 'import x from "not-installed";\nexport default x;\n',
    "site/tool/cycle.ts": 'import "./cycle-b.ts";\nexport default 1;\n',
    "site/tool/cycle-b.ts": 'import "./cycle.ts";\nexport default 2;\n',
    "site/tool/syntax.ts": "export enum A { B }\n",
  });
  try {
    const ids = async (module: string) => (await build(root, module)).diagnostics.map((d) => d.id);
    assert.deepEqual(await ids("tool/json.ts"), ["tool.import-json"]);
    assert.deepEqual(await ids("tool/escape.ts"), ["tool.import-escape"]);
    assert.deepEqual(await ids("tool/missing.ts"), ["tool.import-missing"]);
    assert.deepEqual(await ids("tool/absent.ts"), ["tool.import-missing"]);
    assert.deepEqual(await ids("tool/cycle.ts"), ["tool.import-cycle"]);
    assert.deepEqual(await ids("tool/syntax.ts"), ["tool.build"]);
    assert.deepEqual(await ids("../outside.ts"), ["tool.path"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a package that maps outside itself, or lacks the export, is refused", async () => {
  const root = site({
    "node_modules/bad/package.json": JSON.stringify({ name: "bad", type: "module", exports: { ".": "../evil.js" } }),
    "node_modules/closed/package.json": JSON.stringify({ name: "closed", type: "module", exports: { ".": "./a.js" } }),
    "node_modules/closed/a.js": "export const a = 1;\n",
    "node_modules/evil.js": "export const evil = 1;\n",
    "site/tool/bad.ts": 'import "bad";\n',
    "site/tool/closed.ts": 'import "closed/private";\n',
  });
  try {
    for (const module of ["tool/bad.ts", "tool/closed.ts"]) {
      assert.deepEqual((await build(root, module)).diagnostics.map((d) => d.id), ["tool.import-missing"]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the folder name comes from the module path, and the base is in the URL", async () => {
  assert.equal(toolFolderName("tool/My Tool.ts"), "tool-my-tool");
  assert.equal(toolFolderName("--Tool___Demo--.ts"), "tool-demo");
  assert.equal(toolFolderName("---.ts"), "tool");
  const root = site({ "site/tool/tool.js": "export default 1;\n" });
  try {
    assert.match((await build(root, "tool/tool.js", "")).url, /^\/assets\/tools\/tool-tool\/tool\.[0-9a-f]{10}\.js$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
