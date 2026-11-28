import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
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
