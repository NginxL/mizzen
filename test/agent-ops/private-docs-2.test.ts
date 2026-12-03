// acc-029-private-docs-2: the access manifest maps visible resources to audiences and a policy digest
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

function manifest(out: string): AccessManifest {
  return JSON.parse(readFileSync(join(out, ".mizzen/access.json"), "utf8")) as AccessManifest;
}

test("the access manifest maps visible resources to audiences and a policy digest", async () => {
  const parent = mkdtempSync(join(tmpdir(), "private-docs-2-"));
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": [
        "title: Access",
        "url: https://example.test",
        "collections:",
        "  reports:",
        "    source: _data/reports.yml",
        "    template: _templates/report.md",
        "    permalink: /reports/{id}/",
        "    visibility: [internal]",
        "",
      ].join("\n"),
      "_data/reports.yml": ["- id: q1", "  title: Quarter one", ""].join("\n"),
      "_templates/report.md": ["---", "title: Report", "layout: doc", "---", "", "Report body", ""].join("\n"),
      "index.md": ["---", "title: Home", "layout: doc", "---", "", "Home", ""].join("\n"),
      "private.md": ["---", "title: Private", "layout: doc", "visibility: private", "---", "", "Secret", ""].join("\n"),
      "internal.md": ["---", "title: Internal", "layout: doc", "visibility: [internal]", "---", "", "Internal", ""].join("\n"),
    });

    const publicOut = join(parent, "out-public");
    await build({ root: site, out: publicOut, themeRoot: theme, defaultLayout: "doc", audience: [] });
    const pub = manifest(publicOut);
    assert.equal(pub.version, 1);
    assert.match(pub.policy, /^[0-9a-f]{64}$/);
    assert.deepEqual(pub.variant.audience, []);
    assert.equal(pub.variant.route, "/");
    assert.deepEqual(pub.variant.cache.scope, "public");
    assert.deepEqual(pub.resources.map((resource) => resource.id), ["/"]);
    assert.equal(JSON.stringify(pub).includes("Private"), false);
    assert.equal(JSON.stringify(pub).includes("Internal"), false);
    assert.equal(JSON.stringify(pub).includes("Secret"), false);

    const internalOut = join(parent, "out-internal");
    await build({ root: site, out: internalOut, themeRoot: theme, defaultLayout: "doc", audience: ["internal"] });
    const inside = manifest(internalOut);
    assert.equal(inside.policy, pub.policy, "the policy digest is the same for both variants");
    assert.deepEqual(inside.variant.audience, ["internal"]);
    assert.equal(inside.variant.cache.scope, "audience");
    const internal = inside.resources.find((resource) => resource.id === "/internal/");
    assert.deepEqual(internal, {
      kind: "page",
      id: "/internal/",
      url: "/internal/",
      source: "internal.md",
      audiences: ["internal"],
      private: true,
    });
    const reports = inside.resources.find((resource) => resource.kind === "collection");
    assert.deepEqual(reports, {
      kind: "collection",
      id: "reports",
      audiences: ["internal"],
      private: true,
    });
    assert.equal(JSON.stringify(inside).includes("Secret"), false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
