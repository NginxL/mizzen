import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { FrontMatter, Page } from "../../src/contracts/index.ts";
import { DEFAULT_MODULE_BYTES, readToolDeclaration, readToolDeclarations } from "../../src/tools/declare.ts";

/** A page whose front matter holds the given `tool` value, with the span of a page that has front matter. */
function page(file: string, tool: unknown): Page {
  return {
    url: `/${file.replace(/\.md$/, "/")}`,
    source: { file, line: 4, column: 1, endLine: 4, endColumn: 1 },
    frontMatter: (tool === undefined ? {} : { tool }) as FrontMatter,
    title: file,
    lang: "en",
    dir: "ltr",
    toc: { min: 2, max: 3 },
    headings: [],
    html: "",
    markdown: "",
    kind: "doc",
  };
}

/** A temporary site source holding the given files. */
function source(files: Readonly<Record<string, string>>): string {
  const parent = mkdtempSync(join(tmpdir(), "tool-declare-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(parent, path)), { recursive: true });
    writeFileSync(join(parent, path), text);
  }
  return parent;
}

const SPAN = { file: "guide.md", line: 1, column: 1, endLine: 3, endColumn: 1 };

test("the object form resolves to a declaration with defaults", async () => {
  const dir = source({ "tool/tool.ts": "export {};\n", "tool/rules.json": "{}\n" });
  try {
    const result = await readToolDeclaration(page("guide.md", { module: "tool/tool.ts", data: ["tool/rules.json", "/tool/rules.json"] }), dir);
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.declaration, { module: "tool/tool.ts", data: ["tool/rules.json"], network: false, maxBytes: DEFAULT_MODULE_BYTES, allowImpure: {} });
    const full = await readToolDeclaration(page("guide.md", { module: "tool/tool.ts", network: true, maxBytes: 1000 }), dir);
    assert.deepEqual(full.declaration, { module: "tool/tool.ts", data: [], network: true, maxBytes: 1000, allowImpure: {} });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the string form and a page without a tool declare nothing here", async () => {
  const dir = source({ "tool/tool.js": "x\n" });
  try {
    for (const value of ["tool/tool.js", undefined]) {
      const result = await readToolDeclaration(page("guide.md", value), dir);
      assert.deepEqual(result, { diagnostics: [] });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing module is tool.module-missing at the front matter span", async () => {
  const dir = source({});
  try {
    const result = await readToolDeclaration(page("guide.md", { module: "tool/gone.ts" }), dir);
    assert.equal(result.declaration, undefined);
    assert.deepEqual(result.diagnostics.map((d) => [d.id, d.severity, d.pos]), [["tool.module-missing", "error", SPAN]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a path that leaves the site source is tool.path, and nothing outside is read", async () => {
  const dir = source({ "tool/tool.ts": "x\n" });
  try {
    const result = await readToolDeclaration(page("guide.md", { module: "../evil.ts", data: ["../../etc/passwd"] }), dir);
    assert.deepEqual(result.diagnostics.map((d) => d.id), ["tool.path", "tool.path"]);
    assert.deepEqual(result.diagnostics[0]!.pos, SPAN);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing data file is tool.data-missing", async () => {
  const dir = source({ "tool/tool.ts": "x\n" });
  try {
    const result = await readToolDeclaration(page("guide.md", { module: "tool/tool.ts", data: ["tool/gone.json"] }), dir);
    assert.equal(result.declaration, undefined);
    assert.deepEqual(result.diagnostics.map((d) => [d.id, d.pos]), [["tool.data-missing", SPAN]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("malformed objects are tool.invalid", async () => {
  const dir = source({ "tool/tool.ts": "x\n" });
  try {
    const cases: readonly unknown[] = [
      {},
      { module: 3 },
      { module: "tool/tool.css" },
      { module: "tool/tool.ts", extra: 1 },
      { module: "tool/tool.ts", data: "a.json" },
      { module: "tool/tool.ts", data: [1] },
      { module: "tool/tool.ts", network: "yes" },
      { module: "tool/tool.ts", maxBytes: 0 },
      { module: "tool/tool.ts", maxBytes: 1.5 },
      { module: "tool/tool.ts", allowImpure: ["a"] },
      { module: "tool/tool.ts", allowImpure: { lib: "" } },
    ];
    for (const value of cases) {
      const result = await readToolDeclaration(page("guide.md", value), dir);
      assert.equal(result.declaration, undefined, JSON.stringify(value));
      assert.deepEqual(result.diagnostics.map((d) => d.id), ["tool.invalid"], JSON.stringify(value));
      assert.deepEqual(result.diagnostics[0]!.pos, SPAN);
    }
    const bare: Page = { ...page("guide.md", {}), source: { file: "guide.md", line: 1, column: 1, endLine: 1, endColumn: 1 } };
    const noSpan = await readToolDeclaration(bare, dir);
    assert.equal(noSpan.diagnostics[0]!.pos?.file, "guide.md");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two pages sharing one module build it once, in module order", async () => {
  const dir = source({ "tool/b.ts": "x\n", "tool/a.ts": "x\n" });
  try {
    const result = await readToolDeclarations(
      [page("one.md", { module: "tool/b.ts" }), page("two.md", { module: "tool/a.ts" }), page("three.md", { module: "tool/b.ts", network: true }), page("four.md", "tool/a.ts")],
      dir,
    );
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual([...result.byModule.entries()], [["tool/a.ts", ["/two/"]], ["tool/b.ts", ["/one/", "/three/"]]]);
    assert.equal(result.byPage.get("/three/")!.network, true);
    assert.equal(result.byPage.has("/four/"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
