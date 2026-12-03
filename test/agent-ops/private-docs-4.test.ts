// acc-029-private-docs-4: navigation, search, and related content never name a private page
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { build } from "../../src/pipeline/build.ts";
import { buildModel } from "../../src/model/build.ts";

/** Writes `files` under `root`, creating their folders. */
function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** Every file under `dir`, relative with `/`. */
function filesOf(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = base === "" ? entry.name : `${base}/${entry.name}`;
    if (entry.isDirectory()) out.push(...filesOf(join(dir, entry.name), path));
    else out.push(path);
  }
  return out.sort();
}

const PRIVATE_TITLE = "Confidential pricing";
const PRIVATE = "private-pricing-canary-1928";

test("navigation, search, and related content never name a private page", async () => {
  const parent = mkdtempSync(join(tmpdir(), "private-docs-4-"));
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": ["title: Filter", "url: https://example.test", ""].join("\n"),
      "_data/navigation.yml": [
        "main:",
        "  - title: Home",
        "    url: /",
        "  - title: Guide",
        "    url: /guide/",
        "  - title: Confidential pricing",
        "    url: /private/",
        "",
      ].join("\n"),
      "index.md": ["---", "title: Home", "layout: doc", "---", "", "[Guide](/guide/)", ""].join("\n"),
      "guide.md": ["---", "title: Guide", "layout: doc", "---", "", "Guide body", "", "[Pricing](../private/)", ""].join("\n"),
      "private.md": [
        "---",
        "title: Confidential pricing",
        "layout: doc",
        "visibility: private",
        "---",
        "",
        PRIVATE,
        "",
      ].join("\n"),
    });

    const model = await buildModel(site);
    assert.equal(JSON.stringify(model.site.nav).includes(PRIVATE_TITLE), false);
    assert.equal(JSON.stringify(model.site.nav).includes("/private/"), false);

    const out = join(parent, "out");
    const result = await build({ root: site, out, themeRoot: theme, defaultLayout: "doc" });
    assert.equal(result.diagnostics.some((finding) => finding.severity === "error"), false);
    const leaks = filesOf(out).filter((path) => {
      const contents = readFileSync(join(out, path), "utf8");
      return contents.includes(PRIVATE_TITLE) || contents.includes(PRIVATE) || contents.includes("/private/");
    });
    assert.deepEqual(leaks, [], `private content leaked into: ${leaks.join(", ")}`);
    assert.deepEqual(filesOf(out).filter((path) => path.startsWith("pagefind/")).length > 0, true);
    assert.match(readFileSync(join(out, "guide/index.html"), "utf8"), /Guide body/);
    const related = readFileSync(join(out, "related.json"), "utf8");
    assert.equal(related.includes("/private/"), false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
