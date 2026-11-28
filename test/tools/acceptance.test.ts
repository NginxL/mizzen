import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import type { ToolContext, ToolInput, ToolIsland, ToolModule } from "../../src/contracts/index.ts";
import { build } from "../../src/pipeline/build.ts";
import { checkTool } from "../../src/tools/check.ts";

const EXAMPLE = resolve(import.meta.dirname, "../../examples/tool-island");

/** A temporary copy of the example with its package installed into node_modules. */
function installed(): string {
  const root = mkdtempSync(join(tmpdir(), "tool-island-"));
  cpSync(EXAMPLE, root, { recursive: true });
  execFileSync("npm", ["install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts"], { cwd: root, stdio: "pipe" });
  return root;
}

test("the example tool module passes mizzen tool check with all three input kinds", async () => {
  const root = installed();
  try {
    const file = join(root, "index.md");
    const report = await checkTool({
      root,
      module: "tool/word-stats.ts",
      inputs: [
        { kind: "paste", file },
        { kind: "file", file },
        { kind: "url", file },
      ],
      dataDir: root,
      network: false,
    });
    assert.deepEqual(report.diagnostics.filter((d) => d.severity === "error"), []);
    assert.equal(report.ok, true);
    assert.equal(report.runs.length, 3);
    for (const run of report.runs) assert.ok((run.records ?? 0) > 0, run.input);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** The smallest theme: its layout writes the page's `tool` prop as JSON. */
const THEME = {
  "src/index.ts": 'export const theme = { name: "tool-example", folders: ["layouts"] };\n',
  "layouts/doc.ts": `export default (p: any) =>
  \`<html><head><title>\${p.page.title}</title></head><body><main>\${p.page.html}</main><script id="tool" type="application/json">\${JSON.stringify(p.tool ?? null)}</script></body></html>\`;
`,
};

test("the example builds under its base and the built module runs with a file, a paste, and a url fragment", async () => {
  const root = installed();
  const out = `${root}-out`;
  const theme = `${root}-theme`;
  try {
    for (const [path, text] of Object.entries(THEME)) {
      mkdirSync(dirname(join(theme, path)), { recursive: true });
      writeFileSync(join(theme, path), text);
    }
    const result = await build({ root, out, themeRoot: theme, defaultLayout: "doc" });
    assert.deepEqual(result.diagnostics.filter((d) => d.severity === "error"), []);
    const page = readFileSync(join(out, "tool/index.html"), "utf8");
    const tool = JSON.parse(/<script id="tool" type="application\/json">(.*?)<\/script>/s.exec(page)![1]!) as ToolIsland;
    assert.match(tool.src, /^\/sample\/assets\/tools\/tool-word-stats\/word-stats\.[0-9a-f]{10}\.js$/);
    assert.deepEqual(Object.keys(tool.data), ["tool/stop-words.json"]);
    assert.match(readFileSync(join(out, "index.html"), "utf8"), /type="application\/json">null</, "a page without a tool gets no island");

    const loaded = (await import(pathToFileURL(join(out, tool.src.replace("/sample/", ""))).href)) as { default: ToolModule };
    const context: ToolContext = {
      signal: new AbortController().signal,
      data: async (name: string) => new Uint8Array(readFileSync(join(out, tool.data[name]!.replace("/sample/", "")))),
    };
    const text = "The cat and the dog and a cat";
    const inputs: ToolInput[] = [
      { kind: "paste", text },
      { kind: "file", name: "a.txt", type: "text/plain", bytes: new TextEncoder().encode(text) },
      { kind: "url", value: encodeURIComponent(text) },
    ];
    for (const input of inputs) {
      const outcome = await loaded.default.run(input, context);
      assert.equal(outcome.status, "ok", input.kind);
      assert.deepEqual(outcome.records[0], { word: "cat", count: 2 }, input.kind);
      assert.equal(outcome.downloads?.[0]?.name, "word-stats.csv");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
    rmSync(theme, { recursive: true, force: true });
  }
});
