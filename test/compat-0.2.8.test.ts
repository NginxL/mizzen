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

const baselineFile = fileURLToPath(new URL("../fixtures/compat-0.2.8/baseline.json", import.meta.url));
const site = fileURLToPath(new URL("../fixtures/compat-0.2.4/site", import.meta.url));
const theme = fileURLToPath(new URL("../fixtures/compat-0.2/theme", import.meta.url));
const bin = fileURLToPath(new URL("../bin/mizzen.ts", import.meta.url));

// Captured from the published @velella/mizzen@0.2.8 with `--write-baseline`. The engine version stamp is normalized;
// every other public byte must match. Do not regenerate the baseline to make this test pass: review the difference and
// record it in fixtures/compat-0.2.8/README.md first.

test("a 0.2.8 site keeps every public byte, canonical, redirect, and sitemap URL", async () => {
  const baseline = JSON.parse(await readFile(baselineFile, "utf8")) as ReleaseSnapshot;
  assert.equal(baseline.engine, "0.2.8");
  assert.equal(Object.keys(baseline.files).length, 197);
  const parent = await mkdtemp(join(tmpdir(), "compat-0.2.8-"));
  try {
    cpSync(site, join(parent, "site"), { recursive: true });
    execFileSync(process.execPath, [bin, "build", "site", "--out", "out", "--theme", theme], { cwd: parent, stdio: "pipe" });
    const diff = compareSnapshots(baseline, snapshotOutput(join(parent, "out"), version));
    assert.equal(hasDifferences(diff), false, `the release build differs from 0.2.8:\n${JSON.stringify(diff, null, 2)}`);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
