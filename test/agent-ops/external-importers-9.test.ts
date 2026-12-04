// acc-029-external-importers-9: the shared fidelity report counts pages, blocks, links, and assets and lists unresolved findings with positions
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/index.ts";

const FIXTURE = fileURLToPath(new URL("../../fixtures/external-importers/notion", import.meta.url));

function capture() {
  const logs: string[] = [];
  return { logs, io: { log: (message: string) => logs.push(message), error: () => {} } };
}

test("the accuracy report counts unresolved content separately and matches the bundle inventory", async () => {
  const manifest = JSON.parse(readFileSync(join(FIXTURE, "bundle.json"), "utf8")) as {
    pages: unknown[];
    assets?: unknown[];
  };

  const run = async (...args: string[]) => {
    const { logs, io } = capture();
    const status = await main(["import", "notion", FIXTURE, ...args], io);
    return { status, report: logs.join("\n") };
  };

  const preview = await run();
  assert.equal(preview.status, 0);
  assert.match(preview.report, new RegExp(`^ {2}${String(manifest.pages.length + 1 + (manifest.assets?.length ?? 0))} files: 3 full, 2 approximate, 0 manual$`, "m"));
  assert.match(preview.report, /^ {2}5 blocks: 3 full, 2 approximate, 0 manual$/m);
  assert.match(preview.report, /^ {2}Guide\/Intro\.md {2}blocks 1 -> 1, links 1 -> 1$/m);
  assert.match(preview.report, /^ {2}totals {2}blocks 3 -> 3, links 1 -> 1, assets 1 -> 1, unsupported 0 -> 0$/m);
  assert.match(preview.report, /^2 manual items, 0 errors\.$/m);

  const manual = preview.report
    .split("Manual items:\n")[1]!
    .split("\n")
    .filter((line) => /^ {2}\S+:\d+:\d+ {2}import\./.test(line));
  assert.equal(manual.length, 2, "each unresolved item is listed once");
  for (const line of manual) assert.match(line, /^ {2}\S+:\d+:\d+ {2}import\./, `the finding is navigable: ${line}`);

  const gated = await run("--fail-on-manual");
  assert.equal(gated.status, 1, "an unresolved item is not a full success");
  const allowed = await run("--fail-on-manual", "--allow", "import.block-unsupported,import.visibility-unknown");
  assert.equal(allowed.status, 0, "a recorded decision covers each reviewed item");
});
