// acc-029-private-docs-9: a preview and a normal build apply the same audience rules, and a role or resource removal reaches the next build and host check.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { AccessManifest } from "../../src/contracts/permissions.ts";
import { decideHostAccess } from "../../src/permissions/host.ts";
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

const INTERNAL = "internal-1935-canary";

test("a role or resource removal reaches the next build and host check, in a preview and a normal build", async () => {
  const parent = mkdtempSync(join(tmpdir(), "private-docs-9-"));
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": ["title: Revoked", "url: https://example.test", ""].join("\n"),
      "index.md": ["---", "title: Home", "layout: doc", "---", "", "Home", ""].join("\n"),
      "guide.md": ["---", "title: Guide", "layout: doc", "---", "", "Guide body", "", "[Plan](/internal/)", ""].join("\n"),
      "internal.md": [
        "---",
        "title: Internal plan",
        "layout: doc",
        "visibility: [internal]",
        "---",
        "",
        INTERNAL,
        "",
      ].join("\n"),
    });

    const preview = { canonicalBase: "https://preview.example.test" };
    const normalOut = join(parent, "normal");
    const previewOut = join(parent, "preview");
    await build({ root: site, out: normalOut, themeRoot: theme, defaultLayout: "doc", audience: ["internal"] });
    await build({ root: site, out: previewOut, themeRoot: theme, defaultLayout: "doc", audience: ["internal"], preview });

    const firstNormal = manifestOf(normalOut);
    const firstPreview = manifestOf(previewOut);
    assert.ok(firstNormal.resources.some((resource) => resource.id === "/internal/"));
    const internal = { authenticated: true, audiences: ["internal"] };
    assert.equal(decideHostAccess(firstNormal, { identity: internal, resource: { kind: "page", id: "/internal/" } }).status, 200);
    assert.equal(decideHostAccess(firstPreview, { identity: internal, resource: { kind: "page", id: "/internal/" } }).status, 200);

    // A role removal: `internal` no longer reads the page, and the next build says so in both outputs.
    tree(site, {
      "internal.md": [
        "---",
        "title: Internal plan",
        "layout: doc",
        "visibility: [staff]",
        "---",
        "",
        INTERNAL,
        "",
      ].join("\n"),
    });
    const revokedNormalOut = join(parent, "revoked-normal");
    const revokedPreviewOut = join(parent, "revoked-preview");
    await build({ root: site, out: revokedNormalOut, themeRoot: theme, defaultLayout: "doc", audience: ["internal"] });
    await build({ root: site, out: revokedPreviewOut, themeRoot: theme, defaultLayout: "doc", audience: ["internal"], preview });

    const secondNormal = manifestOf(revokedNormalOut);
    const secondPreview = manifestOf(revokedPreviewOut);
    assert.equal(secondNormal.resources.some((resource) => resource.id === "/internal/"), false);
    assert.equal(secondPreview.resources.some((resource) => resource.id === "/internal/"), false);
    assert.notEqual(secondNormal.policy, firstNormal.policy, "the policy digest changes when a rule changes");
    assert.notEqual(secondNormal.variant.cache.key, firstNormal.variant.cache.key);
    for (const manifest of [secondNormal, secondPreview]) {
      assert.equal(decideHostAccess(manifest, { identity: internal, resource: { kind: "page", id: "/internal/" } }).status, 404);
    }
    for (const out of [revokedNormalOut, revokedPreviewOut]) {
      assert.throws(() => readFileSync(join(out, "internal/index.html")), /ENOENT/);
      const guide = readFileSync(join(out, "guide/index.html"), "utf8");
      assert.equal(guide.includes(INTERNAL), false);
      assert.equal(guide.includes("/internal/"), false, "the reference to a revoked page is redacted too");
      assert.match(guide, /Plan/);
    }

    // A resource removal: the file is gone, so the next build lists it nowhere and the host answers 404.
    rmSync(join(site, "internal.md"));
    const removedOut = join(parent, "removed");
    await build({ root: site, out: removedOut, themeRoot: theme, defaultLayout: "doc", audience: ["internal"] });
    const third = manifestOf(removedOut);
    assert.equal(third.resources.some((resource) => resource.id === "/internal/"), false);
    assert.equal(decideHostAccess(third, { identity: internal, resource: { kind: "page", id: "/internal/" } }).status, 404);
    assert.notEqual(third.policy, secondNormal.policy);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
