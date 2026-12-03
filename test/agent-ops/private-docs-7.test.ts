// acc-029-private-docs-7: a denied request reveals no title, body, or page count
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { AccessManifest, HostAccessDecision } from "../../src/contracts/permissions.ts";
import { accessDenied, decideHostAccess } from "../../src/permissions/host.ts";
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

/** What a denial may say: a status and a stable code, never content or a count. */
function safe(decision: HostAccessDecision): void {
  assert.equal(decision.allowed, false);
  const body = JSON.parse(decision.body ?? "") as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["error", "status"]);
  assert.equal(body.status, decision.status);
  assert.equal(decision.headers["Cache-Control"], "private, no-store");
  assert.equal(decision.headers.Vary, "Authorization");
  for (const secret of ["Confidential", "secret body", "1929-canary", "two pages"]) {
    assert.equal(decision.body?.includes(secret), false);
  }
}

test("a denied request reveals no title, body, or page count", async () => {
  const parent = mkdtempSync(join(tmpdir(), "private-docs-7-"));
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": ["title: Denied", "url: https://example.test", ""].join("\n"),
      "index.md": ["---", "title: Home", "layout: doc", "---", "", "Home", ""].join("\n"),
      "one.md": ["---", "title: Confidential one", "layout: doc", "visibility: [internal]", "---", "", "secret body 1929-canary", ""].join("\n"),
      "two.md": ["---", "title: Confidential two", "layout: doc", "visibility: [internal]", "---", "", "secret body two pages", ""].join("\n"),
    });

    const out = join(parent, "out");
    await build({ root: site, out, themeRoot: theme, defaultLayout: "doc", audience: ["internal"] });
    const manifest = manifestOf(out);

    const unauthenticated = decideHostAccess(manifest, { resource: { kind: "page", id: "/one/" } });
    assert.equal(unauthenticated.status, 401);
    safe(unauthenticated);

    const forbidden = decideHostAccess(manifest, {
      identity: { authenticated: true, audiences: ["finance"] },
      resource: { kind: "page", id: "/one/" },
    });
    assert.equal(forbidden.status, 403);
    safe(forbidden);

    const missing = decideHostAccess(manifest, { resource: { kind: "page", id: "/three/" } });
    assert.equal(missing.status, 404);
    safe(missing);

    // The same policy answers a public resource normally, so a denial is about the request, not a blanket failure.
    const allowed = decideHostAccess(manifest, { resource: { kind: "page", id: "/" } });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body, undefined);

    assert.deepEqual(accessDenied(401).body, unauthenticated.body);
    assert.deepEqual(accessDenied(403).body, forbidden.body);
    assert.deepEqual(accessDenied(404).body, missing.body);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
