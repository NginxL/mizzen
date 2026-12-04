// acc-029-external-importers-7: valid links resolve to stable IDs, redirects are kept, and a broken anchor stays visible in the accuracy report
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/index.ts";

const FIXTURE = fileURLToPath(new URL("../../fixtures/external-importers/notion", import.meta.url));

test("a valid link and its anchor resolve, a broken anchor is reported, and the old address redirects", async () => {
  const parent = mkdtempSync(join(tmpdir(), "external-importers-7-"));
  try {
    const root = join(parent, "bundle");
    cpSync(FIXTURE, root, { recursive: true });
    const intro = join(root, "Guide/Intro.md");
    const text = `${readFileSync(intro, "utf8")}\n[Broken](Setup.md#missing).\n`;
    writeFileSync(intro, text);
    const manifestPath = join(root, "bundle.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { hashes: Record<string, string> };
    manifest.hashes["Guide/Intro.md"] = createHash("sha256").update(text).digest("hex");
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

    const out = join(parent, "site");
    const logs: string[] = [];
    const status = await main(["import", "notion", root, "--out", out], { log: (message) => logs.push(message), error: () => {} });
    assert.equal(status, 0);

    const page = readFileSync(join(out, "guide/intro.md"), "utf8");
    assert.match(page, /\[Setup\]\(\/guide\/setup\/#install\)/, "the valid page link keeps its anchor");
    assert.match(page, /\[Broken\]\(\/guide\/setup\/#missing\)/, "the broken anchor is rewritten and left visible");

    const report = logs.join("\n");
    const anchors = [...report.matchAll(/Guide\/Intro\.md:(\d+):1 {2}import\.unresolved-anchor {2}(.*)$/gm)];
    assert.equal(anchors.length, 1, "only the missing anchor is reported");
    assert.match(anchors[0]![2]!, /#missing/);
    assert.match(anchors[0]![2]!, /Guide\/Setup\.md/);

    const config = readFileSync(join(out, "mizzen.yml"), "utf8");
    assert.match(config, /redirects:/);
    assert.match(config, /\/legacy\/intro\/: \/guide\/intro\//);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
