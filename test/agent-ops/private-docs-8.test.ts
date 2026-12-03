// acc-029-private-docs-8: a private preview and a public request never share an audience variant or a public cache key.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { AccessManifest } from "../../src/contracts/permissions.ts";
import { build } from "../../src/pipeline/build.ts";

/** Writes `files` under `root`, creating their folders. */
function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function manifestOf(out: string): AccessManifest {
  return JSON.parse(readFileSync(join(out, ".mizzen/access.json"), "utf8")) as AccessManifest;
}

test("a private preview and a public request never share a cache key", async () => {
  const parent = mkdtempSync(join(tmpdir(), "private-docs-8-"));
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": ["title: Cache", "url: https://example.test", ""].join("\n"),
      "index.md": ["---", "title: Home", "layout: doc", "---", "", "Home", ""].join("\n"),
      "guide.md": ["---", "title: Guide", "layout: doc", "---", "", "Guide", ""].join("\n"),
      "internal.md": [
        "---",
        "title: Internal",
        "layout: doc",
        "visibility: [internal]",
        "---",
        "",
        "Internal",
        "",
      ].join("\n"),
    });

    const publicOut = join(parent, "public");
    const audienceOut = join(parent, "audience");
    const previewOut = join(parent, "preview");
    const audiencePreviewOut = join(parent, "audience-preview");
    await build({ root: site, out: publicOut, themeRoot: theme, defaultLayout: "doc" });
    await build({ root: site, out: audienceOut, themeRoot: theme, defaultLayout: "doc", audience: ["internal"] });
    await build({
      root: site,
      out: previewOut,
      themeRoot: theme,
      defaultLayout: "doc",
      preview: { canonicalBase: "https://preview.example.test" },
    });
    await build({
      root: site,
      out: audiencePreviewOut,
      themeRoot: theme,
      defaultLayout: "doc",
      audience: ["internal"],
      preview: { canonicalBase: "https://preview.example.test" },
    });

    const publicManifest = manifestOf(publicOut);
    const audienceManifest = manifestOf(audienceOut);
    const previewManifest = manifestOf(previewOut);
    const audiencePreviewManifest = manifestOf(audiencePreviewOut);

    assert.deepEqual(publicManifest.variant.cache.scope, "public");
    assert.deepEqual(publicManifest.variant.cache.directives, ["public, max-age=300"]);
    assert.deepEqual(audienceManifest.variant.cache.scope, "audience");
    assert.deepEqual(audienceManifest.variant.cache.directives, ["private, no-store"]);
    assert.deepEqual(previewManifest.variant.cache.scope, "preview");
    assert.deepEqual(previewManifest.variant.cache.directives, ["private, no-store"]);
    assert.deepEqual(audiencePreviewManifest.variant.cache.scope, "preview");

    const keys = new Set([
      publicManifest.variant.cache.key,
      audienceManifest.variant.cache.key,
      previewManifest.variant.cache.key,
      audiencePreviewManifest.variant.cache.key,
    ]);
    assert.equal(keys.size, 4, "every variant keeps its own cache key");
    for (const key of keys) assert.match(key, /^[0-9a-f]{64}$/);

    // A second preview at another canonical base is another variant, even for the same audience and policy.
    const otherPreviewOut = join(parent, "other-preview");
    await build({
      root: site,
      out: otherPreviewOut,
      themeRoot: theme,
      defaultLayout: "doc",
      preview: { canonicalBase: "https://other.example.test" },
    });
    assert.notEqual(manifestOf(otherPreviewOut).variant.cache.key, previewManifest.variant.cache.key);

    const publicHeaders = readFileSync(join(publicOut, "_headers"), "utf8");
    const audienceHeaders = readFileSync(join(audienceOut, "_headers"), "utf8");
    const previewHeaders = readFileSync(join(previewOut, "_headers"), "utf8");
    assert.match(publicHeaders, /Vary: Authorization/);
    assert.match(publicHeaders, /Cache-Control: public, max-age=300/);
    assert.match(audienceHeaders, /Cache-Control: private, no-store/);
    assert.match(previewHeaders, /Cache-Control: private, no-store/);
    assert.notEqual(publicHeaders, audienceHeaders);

    // The preview build applies the same visibility rules: the public preview still omits the internal page.
    assert.throws(() => readFileSync(join(previewOut, "internal/index.html")), /ENOENT/);
    assert.match(readFileSync(join(audiencePreviewOut, "internal/index.html"), "utf8"), /Internal/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
