// acc-029-external-importers-4: GitBook navigation and valid links survive, and unsupported variant semantics are reported explicitly
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/index.ts";

const FIXTURE = fileURLToPath(new URL("../../fixtures/external-importers/gitbook", import.meta.url));

test("GitBook content, navigation, and links map to Mizzen and a variant is reported rather than hidden", async () => {
  const parent = mkdtempSync(join(tmpdir(), "external-importers-4-"));
  try {
    const out = join(parent, "site");
    const logs: string[] = [];
    const status = await main(["import", "gitbook", FIXTURE, "--out", out], {
      log: (message) => logs.push(message),
      error: () => {},
    });
    assert.equal(status, 0);

    const home = readFileSync(join(out, "index.md"), "utf8");
    assert.match(home, /Start with \[Install\]\(\/guide\/install\/#install\)/, "the valid link names its destination and keeps the anchor");
    const navigation = readFileSync(join(out, "_data/navigation.yml"), "utf8");
    assert.match(navigation, /title: Intro/);
    assert.match(navigation, /url: \//);
    assert.match(navigation, /title: Guide/);
    assert.match(navigation, /url: \/guide\/install\//);
    assert.match(navigation, /url: \/guide\/deploy\//);

    const report = logs.join("\n");
    assert.match(report, /import\.variant/);
    assert.match(report, /`v2` builds from `v1`/);
    assert.match(report, /the v2 deploy step runs after migration/);
    assert.match(report, /Guide\/Deploy\.md:1:1 {2}import\.variant/);
    assert.doesNotMatch(report, /import\.unresolved-link/, "the valid link resolves");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
