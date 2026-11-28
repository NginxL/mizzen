import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { buildToolModule } from "../../src/tools/build-module.ts";
import { checkPurity, scanPurity } from "../../src/tools/purity.ts";

/** A temporary site root holding the given files; the site source is its `site` folder. */
function site(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "tool-purity-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** Builds the tool and checks the purity of its graph. */
async function check(root: string, options: { network?: boolean; allowImpure?: Record<string, string>; module?: string } = {}) {
  const built = await buildToolModule({ root, source: join(root, "site"), module: options.module ?? "tool/tool.ts", base: "" });
  return checkPurity({ root, sources: built.sources, network: options.network ?? false, ...(options.allowImpure === undefined ? {} : { allowImpure: options.allowImpure }) });
}

test("a pure module passes", async () => {
  const root = site({ "site/tool/tool.ts": "export default { run: async (input: unknown) => ({ status: 'ok', message: String(input), records: [] }) };\n" });
  try {
    assert.deepEqual(await check(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a DOM global is reported at its file, line, and column with a hint", async () => {
  const root = site({ "site/tool/tool.ts": "const a = 1;\n\nexport const title = (): string => {\n  return document.title;\n};\n" });
  try {
    const found = await check(root);
    assert.equal(found.length, 1);
    assert.equal(found[0]!.id, "tool.not-pure");
    assert.deepEqual(found[0]!.pos, { file: "site/tool/tool.ts", line: 4, column: 10, endLine: 4, endColumn: 17 });
    assert.match(found[0]!.help!, /rendering belongs to the theme/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("importing a stylesheet is reported at the specifier", async () => {
  const root = site({ "site/tool/tool.ts": 'import "./tool.css";\nexport default 1;\n', "site/tool/tool.css": "a{}\n" });
  try {
    const built = await buildToolModule({ root, source: join(root, "site"), module: "tool/tool.ts", base: "" });
    assert.deepEqual(built.diagnostics.map((d) => d.id), ["tool.import-type"]);
    const reported = await check(root);
    assert.deepEqual(reported.map((d) => [d.id, d.pos?.file, d.pos?.line, d.pos?.column]), [["tool.not-pure", "site/tool/tool.ts", 1, 8]]);
    const found = scanPurity('import "./tool.css";\nimport x from "./a.svg";\nconst y = import("./b.html");\nimport z from "./ok.js";\n', false);
    assert.deepEqual(found.map((f) => [f.kind, f.name, f.line, f.column]), [["import", "./tool.css", 1, 8], ["import", "./a.svg", 2, 15], ["import", "./b.html", 3, 18]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fetch is reported without network and allowed with it, and context.fetch is always fine", async () => {
  const root = site({ "site/tool/tool.ts": "export default async () => {\n  const r = await fetch('/x');\n  return r;\n};\n" });
  try {
    const without = await check(root);
    assert.deepEqual(without.map((d) => [d.id, d.pos?.line, d.pos?.column]), [["tool.not-pure", 2, 19]]);
    assert.match(without[0]!.message, /network: true/);
    assert.deepEqual(await check(root, { network: true }), []);
    assert.deepEqual(scanPurity("export const f = (context) => context.fetch('/x');", false), []);
    assert.equal(scanPurity("globalThis.fetch('/x');", false).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("comments, strings, templates, and property names are not code", () => {
  const code = [
    "// document window",
    "/* localStorage",
    "   document */",
    "const a = 'document';",
    'const b = "window";',
    "const c = `a document ${1 + 1} window`;",
    "const d = x.document + y.localStorage;",
    "const e = /document/g.test('a');",
    "const f = a / 2 / document2;",
  ].join("\n");
  assert.deepEqual(scanPurity(code, false), []);
  const hits = scanPurity("const t = `${document.title}`;\nel.innerHTML = '';\nel.insertAdjacentHTML('x', 'y');\nnew HTMLElement(); customElements.define(); window.x; localStorage.y;\n", false);
  assert.deepEqual(hits.map((h) => h.name), ["document", "innerHTML", "insertAdjacentHTML", "HTMLElement", "customElements", "window", "localStorage"]);
  assert.deepEqual(hits.map((h) => h.line), [1, 2, 3, 4, 4, 4, 4]);
});

test("the check runs on package files too, and allowImpure skips a package with its reason", async () => {
  const root = site({
    "node_modules/dom-lib/package.json": JSON.stringify({ name: "dom-lib", type: "module", exports: "./index.js" }),
    "node_modules/dom-lib/index.js": "export const mount = (el) => { el.innerHTML = 'x'; };\n",
    "site/tool/tool.ts": 'import { mount } from "dom-lib";\nexport default mount;\n',
  });
  try {
    const found = await check(root);
    assert.deepEqual(found.map((d) => [d.id, d.pos?.file]), [["tool.not-pure", "node_modules/dom-lib/index.js"]]);
    const allowed = await check(root, { allowImpure: { "dom-lib": "mount is never called from run" } });
    assert.deepEqual(allowed.map((d) => [d.id, d.severity]), [["tool.impure-allowed", "info"]]);
    assert.match(allowed[0]!.message, /mount is never called from run/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
