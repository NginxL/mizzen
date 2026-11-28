import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareSnapshots, hasDifferences, snapshotOutput, type ReleaseSnapshot } from "../scripts/release-compat.ts";
import { version } from "../src/index.ts";

const catalogueBaseline = fileURLToPath(new URL("../fixtures/compat-0.2.7/baseline.json", import.meta.url));
const catalogueSite = fileURLToPath(new URL("../fixtures/compat-0.2.4/site", import.meta.url));
const toolSocialBaseline = fileURLToPath(new URL("../fixtures/compat-0.2.7-tool-social/baseline.json", import.meta.url));
const toolSocialSite = fileURLToPath(new URL("../fixtures/compat-0.2.7-tool-social/site", import.meta.url));
const theme = fileURLToPath(new URL("../fixtures/compat-0.2/theme", import.meta.url));
const bin = fileURLToPath(new URL("../bin/mizzen.ts", import.meta.url));

// Captured from the published @velella/mizzen@0.2.7 with `--write-baseline`. The engine version stamp is normalized;
// every other public byte must match, except the differences fixtures/compat-0.2.7/README.md explains. Do not
// regenerate a baseline to make a test pass.

async function build(source: string): Promise<{ out: string; parent: string }> {
  const parent = await mkdtemp(join(tmpdir(), "compat-0.2.7-"));
  cpSync(source, join(parent, "site"), { recursive: true });
  execFileSync(process.execPath, [bin, "build", "site", "--out", "out", "--theme", theme], { cwd: parent, stdio: "pipe" });
  return { out: join(parent, "out"), parent };
}

test("a 0.2.7 site keeps its pages, canonicals, JSON, and Markdown; only the redirect pages differ, and they forward the query", async () => {
  const baseline = JSON.parse(await readFile(catalogueBaseline, "utf8")) as ReleaseSnapshot;
  assert.equal(baseline.engine, "0.2.7");
  assert.equal(Object.keys(baseline.files).length, 197);
  const { out, parent } = await build(catalogueSite);
  try {
    const diff = compareSnapshots(baseline, snapshotOutput(out, version));
    // The intended difference: a redirect page now carries the script that forwards the query string and fragment.
    assert.deepEqual(diff.changed, ["legacy.html", "old-guide/index.html"]);
    assert.deepEqual({ ...diff, changed: [] }, { missing: [], changed: [], added: [], canonicals: [], redirects: false, sitemap: [] });
    for (const page of diff.changed) assert.match(await readFile(join(out, page), "utf8"), /location\.search/, page);
    // The `_redirects` file, which hosts read, and every canonical link are unchanged.
    assert.equal(baseline.redirects, snapshotOutput(out, version).redirects);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("the string form of tool: and a site-only social template give the 0.2.7 bytes", async () => {
  const baseline = JSON.parse(await readFile(toolSocialBaseline, "utf8")) as ReleaseSnapshot;
  assert.equal(baseline.engine, "0.2.7");
  assert.ok("assets/social/index.png" in baseline.files && "tool/calculator.js" in baseline.files);
  const { out, parent } = await build(toolSocialSite);
  try {
    const diff = compareSnapshots(baseline, snapshotOutput(out, version));
    assert.equal(hasDifferences(diff), false, `the release build differs from 0.2.7:\n${JSON.stringify(diff, null, 2)}`);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
