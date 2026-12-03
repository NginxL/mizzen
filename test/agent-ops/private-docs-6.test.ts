// acc-029-private-docs-6: a host adapter resolves permitted and denied requests without an authentication service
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

test("a host adapter resolves permitted and denied requests without an authentication service", async () => {
  const parent = mkdtempSync(join(tmpdir(), "private-docs-6-"));
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": ["title: Host", "url: https://example.test", ""].join("\n"),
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

    const out = join(parent, "out");
    await build({ root: site, out, themeRoot: theme, defaultLayout: "doc", audience: ["internal"] });
    const manifest = manifestOf(out);

    const publicRead = decideHostAccess(manifest, { resource: { kind: "page", id: "/guide/" } });
    assert.equal(publicRead.status, 200);
    assert.equal(publicRead.allowed, true);
    assert.equal(publicRead.body, undefined);

    const anonymous = decideHostAccess(manifest, { resource: { kind: "page", id: "/internal/" } });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.allowed, false);
    assert.equal(anonymous.headers["Cache-Control"], "private, no-store");
    assert.equal(anonymous.body?.includes("Internal"), false);

    const wrong = decideHostAccess(manifest, {
      identity: { authenticated: true, audiences: ["finance"] },
      resource: { kind: "page", id: "/internal/" },
    });
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body?.includes("Internal"), false);

    const permitted = decideHostAccess(manifest, {
      identity: { authenticated: true, audiences: ["internal"] },
      resource: { kind: "page", id: "/internal/" },
    });
    assert.equal(permitted.status, 200);
    assert.equal(permitted.allowed, true);
    assert.equal(permitted.headers.Vary, "Authorization");

    const unknown = decideHostAccess(manifest, { resource: { kind: "page", id: "/does-not-exist/" } });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body?.includes("/internal/"), false);

    // The public variant does not enumerate a private page: the host reports the same 404 it reports for a typo.
    const publicOut = join(parent, "public");
    await build({ root: site, out: publicOut, themeRoot: theme, defaultLayout: "doc" });
    const publicManifest = manifestOf(publicOut);
    const hidden = decideHostAccess(publicManifest, { resource: { kind: "page", id: "/internal/" } });
    assert.equal(hidden.status, 404);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
