import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { ToolIsland } from "../../src/contracts/index.ts";
import { build } from "../../src/pipeline/build.ts";

function tree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** A theme whose layout writes the page's `tool` prop as JSON, so a test can read what the layout received. */
export const THEME = {
  "src/index.ts": 'export const theme = { name: "tool-test", folders: ["layouts"] };\n',
  "layouts/doc.ts": `export default (p: any) =>
  \`<html><head><title>\${p.page.title}</title></head><body><main>\${p.page.html}</main><script id="tool" type="application/json">\${JSON.stringify(p.tool ?? null)}</script></body></html>\`;
`,
};

const MODULE = `import { helper } from "./helper.ts";
export default {
  contractVersion: 1,
  name: "demo",
  inputs: ["paste"],
  async run(input: { kind: string; text?: string }, context: { data(name: string): Promise<Uint8Array> }) {
    const extra = new TextDecoder().decode(await context.data("tool/extra.txt"));
    return { status: "ok", message: helper(input.text ?? "") + extra, records: [] };
  },
};
`;

/** The island a page's layout received, or `null` when it got none. */
function islandOf(out: string, page: string): ToolIsland | null {
  const html = readFileSync(join(out, page), "utf8");
  return JSON.parse(/<script id="tool" type="application\/json">(.*?)<\/script>/s.exec(html)![1]!) as ToolIsland | null;
}

async function run(files: Record<string, string>): Promise<{ out: string; result: Awaited<ReturnType<typeof build>>; done: () => void }> {
  const parent = mkdtempSync(join(tmpdir(), "tool-render-"));
  const site = join(parent, "site");
  tree(site, files);
  const theme = join(parent, "theme");
  tree(theme, THEME);
  const out = join(parent, "out");
  const result = await build({ root: site, out, themeRoot: theme, defaultLayout: "doc" });
  return { out, result, done: () => rmSync(parent, { recursive: true, force: true }) };
}

test("a tool page's layout gets the module and data URLs under the base, and other pages get none", async () => {
  const { out, result, done } = await run({
    "mizzen.yml": "title: Sample\nbase: /sample\n",
    "index.md": "---\ntitle: Home\n---\n\nNo tool.\n",
    "a.md": "---\ntitle: A\ntool:\n  module: tool/demo.ts\n  data: [tool/extra.txt]\n---\n\nA\n",
    "b.md": "---\ntitle: B\ntool:\n  module: tool/demo.ts\n  data: [tool/extra.txt]\n---\n\nB\n",
    "tool/demo.ts": MODULE,
    "tool/helper.ts": "export const helper = (text: string): string => text.toUpperCase();\n",
    "tool/extra.txt": "!",
  });
  try {
    assert.deepEqual(result.diagnostics.filter((d) => d.severity === "error"), []);
    const a = islandOf(out, "a/index.html")!;
    assert.match(a.src, /^\/sample\/assets\/tools\/tool-demo\/demo\.[0-9a-f]{10}\.js$/);
    assert.deepEqual(Object.keys(a.data), ["tool/extra.txt"]);
    assert.match(a.data["tool/extra.txt"]!, /^\/sample\/assets\/tools\/tool-demo\/data\/extra\.[0-9a-f]{10}\.txt$/);
    assert.equal(a.network, false);
    assert.equal(a.contractVersion, 1);
    assert.deepEqual(islandOf(out, "b/index.html"), a, "a module two pages declare is built once");
    assert.equal(islandOf(out, "index.html"), null);
    for (const url of [a.src, a.data["tool/extra.txt"]!]) assert.ok(existsSync(join(out, url.replace("/sample/", ""))), url);
    assert.equal(readFileSync(join(out, a.data["tool/extra.txt"]!.replace("/sample/", "")), "utf8"), "!");
    const helper = result.files.filter((f) => /^assets\/tools\/tool-demo\/helper\./.test(f));
    assert.equal(helper.length, 1);
  } finally {
    done();
  }
});

test("a tool with an error reports it and gives its page no island", async () => {
  const { out, result, done } = await run({
    "mizzen.yml": "title: Sample\n",
    "a.md": "---\ntitle: A\ntool:\n  module: tool/bad.ts\n---\n\nA\n",
    "tool/bad.ts": 'export default { run: () => document.title };\n',
  });
  try {
    assert.ok(result.diagnostics.some((d) => d.id === "tool.not-pure" && d.severity === "error"));
    assert.equal(islandOf(out, "a/index.html"), null);
    assert.equal(result.files.some((f) => f.startsWith("assets/tools/")), false);
  } finally {
    done();
  }
});

test("the string form still copies one file and gives the layout no island", async () => {
  const { out, result, done } = await run({
    "mizzen.yml": "title: Sample\n",
    "a.md": "---\ntitle: A\ntool: tool/old.js\n---\n\nA\n",
    "tool/old.js": "export {};\n",
  });
  try {
    assert.deepEqual(result.diagnostics.filter((d) => d.severity === "error"), []);
    assert.equal(islandOf(out, "a/index.html"), null);
    assert.ok(result.files.includes("tool/old.js"));
  } finally {
    done();
  }
});

test("two builds of the same site write the same bytes", async () => {
  const files = {
    "mizzen.yml": "title: Sample\nbase: /sample\n",
    "a.md": "---\ntitle: A\ntool:\n  module: tool/demo.ts\n  data: [tool/extra.txt]\n---\n\nA\n",
    "tool/demo.ts": MODULE,
    "tool/helper.ts": "export const helper = (text: string): string => text;\n",
    "tool/extra.txt": "!",
  };
  const one = await run(files);
  const two = await run(files);
  try {
    assert.deepEqual(one.result.files, two.result.files);
    for (const f of one.result.files) assert.deepEqual(readFileSync(join(one.out, f)), readFileSync(join(two.out, f)), f);
  } finally {
    one.done();
    two.done();
  }
});
