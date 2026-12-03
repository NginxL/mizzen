// acc-029-private-docs-3: each audience variant is built from its permitted content and its own cache boundary
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { AccessManifest } from "../../src/contracts/permissions.ts";
import { parseArgs } from "../../src/cli/index.ts";
import { build } from "../../src/pipeline/build.ts";

/** Writes `files` under `root`, creating their folders. */
function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

test("the CLI names an audience variant, repeatable and checked", () => {
  assert.deepEqual(parseArgs(["build", "site", "--audience", "internal", "--audience", "finance"]), {
    options: {
      command: "build",
      root: "site",
      out: "dist",
      audience: ["internal", "finance"],
    },
  });
  const bad = parseArgs(["build", "site", "--audience", "not a name"]);
  assert.ok("error" in bad);
  assert.match(bad.error, /--audience/);
  const wrong = parseArgs(["check", "site", "--audience", "internal"]);
  assert.ok("error" in wrong);
});

test("each audience variant is built from its permitted content and its own cache boundary", async () => {
  const parent = mkdtempSync(join(tmpdir(), "private-docs-3-"));
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": ["title: Variants", "url: https://example.test", ""].join("\n"),
      "index.md": ["---", "title: Home", "layout: doc", "---", "", "Home", ""].join("\n"),
      "guide.md": [
        "---",
        "title: Guide",
        "layout: doc",
        "---",
        "",
        "Everyone",
        "",
        ':::audience{name="internal"}',
        "Internal only",
        ":::",
        "",
      ].join("\n"),
    });

    const publicOut = join(parent, "public");
    const internalOut = join(parent, "internal");
    await build({ root: site, out: publicOut, themeRoot: theme, defaultLayout: "doc" });
    await build({ root: site, out: internalOut, themeRoot: theme, defaultLayout: "doc", audience: ["internal"] });

    assert.equal(readFileSync(join(publicOut, "guide/index.html"), "utf8").includes("Internal only"), false);
    assert.equal(readFileSync(join(internalOut, "guide/index.html"), "utf8").includes("Internal only"), true);

    const pub = JSON.parse(readFileSync(join(publicOut, ".mizzen/access.json"), "utf8")) as AccessManifest;
    const inside = JSON.parse(readFileSync(join(internalOut, ".mizzen/access.json"), "utf8")) as AccessManifest;
    assert.equal(pub.variant.route, "/");
    assert.equal(inside.variant.route, "/");
    assert.notEqual(pub.variant.cache.key, inside.variant.cache.key);
    assert.deepEqual(pub.variant.cache.directives, ["public, max-age=300"]);
    assert.deepEqual(inside.variant.cache.directives, ["private, no-store"]);
    assert.deepEqual(pub.resources.map((resource) => resource.id), ["/", "/guide/"]);
    assert.deepEqual(inside.resources.map((resource) => resource.id), ["/", "/guide/"]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
