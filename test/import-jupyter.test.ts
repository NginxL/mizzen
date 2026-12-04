import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { runImport } from "../src/cli/import.ts";

function workspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "jupyter-import-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source");
  const out = join(root, "out");
  mkdirSync(source);
  function write(name: string, cells: readonly unknown[], nbformat = 4) {
    const text = JSON.stringify({ nbformat, nbformat_minor: 1, metadata: {}, cells }, null, 2);
    writeFileSync(join(source, name), text);
    return text.split("\n");
  }
  async function run(destination = out) {
    const messages: string[] = [];
    const status = await runImport("jupyter", source, { log: (line) => messages.push(line), error: (line) => messages.push(line) }, destination);
    return { status, report: messages.join("\n") };
  }
  return { root, source, out, write, run };
}

test("notebook links use mapped routes and warnings use the original cell source span", async (t) => {
  const { write, run, out } = workspace(t);
  write("next.ipynb", [{ cell_type: "markdown", source: "# Target" }]);
  const lines = write("index.ipynb", [
    { cell_type: "markdown", source: ["[next](next.ipynb#target)\n", "[missing](absent.ipynb)"], attachments: { "local.png": {} } },
    { cell_type: "raw", source: "raw cell" },
    { cell_type: "markdown", source: [0] },
    { cell_type: "code", source: "sample = '```'", outputs: [
      { output_type: "error", traceback: ["\u001b[31mstored <error>\u001b[0m", "second line"] },
      { output_type: "execute_result", data: { "text/plain": false } },
      { output_type: "update_display_data" },
      { output_type: "display_data", data: {} },
    ] },
    { cell_type: "code", source: "pass" },
  ]);
  const { status, report } = await run();
  assert.equal(status, 0, report);
  const generated = readFileSync(join(out, "index.md"), "utf8");
  assert.match(generated, /\[next\]\(\/next\/#target\)/u);
  assert.match(generated, /````\nsample = '```'\n````/u);
  assert.match(generated, /<pre><code>stored &lt;error&gt;&#10;second line<\/code><\/pre>/u);
  const line = lines.findIndex((text) => text.includes('"source": [')) + 1;
  assert.ok(report.includes(`index.ipynb:${line}:17  import.unresolved-link`), report);
  for (const id of ["attachments", "cell-type", "cell-source", "output-invalid", "output-type", "outputs"]) {
    assert.ok(report.includes(`jupyter.${id}  `), report);
  }
});

test("a newer major prevents writes, and generation refuses a symlink parent into the source", async (t) => {
  const { root, source, out, write, run } = workspace(t);
  write("index.ipynb", [], 5);
  const invalid = await run();
  assert.equal(invalid.status, 1);
  assert.match(invalid.report, /index\.ipynb:2:15  jupyter\.version/u);
  assert.equal(existsSync(out), false);

  write("index.ipynb", []);
  const alias = join(root, "alias");
  symlinkSync(source, alias, "junction");
  const refused = await run(join(alias, "nested", "result"));
  assert.equal(refused.status, 1);
  assert.match(refused.report, /import\.destination-in-source/u);
  assert.equal(existsSync(join(source, "nested")), false);
});
