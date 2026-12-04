// acc-029-editorial-workflow-6: an expired page leaves its route, sitemap, and every page-derived artifact, and its old address redirects or keeps an explicit tombstone
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { editorialSnapshot } from "../../src/editorial/index.ts";
import { buildModel } from "../../src/model/build.ts";
import { build } from "../../src/pipeline/build.ts";
import { editorialSite, markdownPage, writeEditorialLock } from "./editorial-fixture.ts";

const CANARY = "sunset-canary-1925";
const POLICY = ["default:", "  owner: docs", "  reviewers: [grace]", "  required: 1", "  roles: [reviewer]", ""].join("\n");

function notice(destination: string): string {
  return markdownPage("Notice", CANARY, `editorial:\n  expires: 2026-06-01${destination === "" ? "" : `\n  destination: ${destination}`}`);
}

test("an expired page leaves the route, sitemap, and model while the old address redirects to its destination", async () => {
  const parent = mkdtempSync(join(tmpdir(), "editorial-expiry-"));
  try {
    const { site, theme } = editorialSite(parent, {
      "_data/editorial-policy.yml": POLICY,
      "guide/notice.md": notice("/archive/"),
      "archive.md": markdownPage("Archive", "Older notices live here."),
    });
    const plain = await buildModel(site);
    const body = plain.site.pages.find((page) => page.source.file === "guide/notice.md")?.markdown;
    assert.ok(body !== undefined);
    writeEditorialLock(site, [{
      page: "guide/notice.md",
      state: "approved",
      reviewers: ["grace"],
      approvals: [{ actor: "grace", roles: ["reviewer"], at: "2026-05-01", decision: "approved", snapshot: editorialSnapshot(body) }],
    }]);

    const outBefore = join(parent, "out-before");
    await build({ root: site, out: outBefore, themeRoot: theme, defaultLayout: "doc", asOf: "2026-05-31" });
    assert.match(readFileSync(join(outBefore, "guide/notice/index.html"), "utf8"), new RegExp(CANARY));
    assert.match(readFileSync(join(outBefore, "sitemap.xml"), "utf8"), /\/guide\/notice\//);

    const before = await buildModel(site, { asOf: "2026-05-31" });
    assert.deepEqual(before.diagnostics, []);
    assert.ok(before.site.pages.some((page) => page.source.file === "guide/notice.md"));

    const outAfter = join(parent, "out-after");
    await build({ root: site, out: outAfter, themeRoot: theme, defaultLayout: "doc", asOf: "2026-06-01" });
    const redirect = readFileSync(join(outAfter, "guide/notice/index.html"), "utf8");
    assert.match(redirect, /\/archive\//);
    assert.equal(redirect.includes(CANARY), false, "the expired page's body is gone");
    assert.doesNotMatch(readFileSync(join(outAfter, "sitemap.xml"), "utf8"), /\/guide\/notice\//);
    assert.match(readFileSync(join(outAfter, "_redirects"), "utf8"), /\/guide\/notice\/ https:\/\/example\.test\/archive\/ 301/);

    const after = await buildModel(site, { asOf: "2026-06-01" });
    assert.deepEqual(after.diagnostics, []);
    assert.equal(after.site.pages.some((page) => page.source.file === "guide/notice.md"), false, "the route, search record, feed entry, and sitemap entry all come from the pages");
    assert.deepEqual(
      after.site.editorial?.withheld.map(({ source, reason, destination }) => ({ source, reason, destination })),
      [{ source: "guide/notice.md", reason: "expired", destination: "/archive/" }],
    );
    assert.equal(after.site.editorial?.counts.expired, 1);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("an expired page without a destination keeps an explicit tombstone instead of its old body", async () => {
  const parent = mkdtempSync(join(tmpdir(), "editorial-tombstone-"));
  try {
    const { site, theme } = editorialSite(parent, {
      "_data/editorial-policy.yml": POLICY,
      "guide/notice.md": notice(""),
    });
    const plain = await buildModel(site);
    const body = plain.site.pages.find((page) => page.source.file === "guide/notice.md")?.markdown;
    assert.ok(body !== undefined);
    writeEditorialLock(site, [{
      page: "guide/notice.md",
      state: "approved",
      reviewers: ["grace"],
      approvals: [{ actor: "grace", roles: ["reviewer"], at: "2026-05-01", decision: "approved", snapshot: editorialSnapshot(body) }],
    }]);

    const out = join(parent, "out");
    await build({ root: site, out, themeRoot: theme, defaultLayout: "doc", asOf: "2026-06-01" });
    const tombstone = readFileSync(join(out, "guide/notice/index.html"), "utf8");
    assert.match(tombstone, /has been removed/);
    assert.equal(tombstone.includes(CANARY), false);
    assert.doesNotMatch(readFileSync(join(out, "sitemap.xml"), "utf8"), /\/guide\/notice\//);

    writeFileSync(join(site, "guide/expired-destination.md"), markdownPage("Other", CANARY, "editorial:\n  expires: 2026-06-01\n  destination: archive"));
    writeEditorialLock(site, [{
      page: "guide/expired-destination.md",
      state: "approved",
      approvals: [{ actor: "grace", roles: ["reviewer"], at: "2026-05-01", decision: "approved", snapshot: "a".repeat(64) }],
    }]);
    const invalid = await buildModel(site, { asOf: "2026-06-01" });
    assert.ok(invalid.site.editorial?.withheld.some(({ source, reason }) => source === "guide/expired-destination.md" && reason === "expired"));
    assert.equal(invalid.diagnostics.some((finding) => finding.id === "redirects.invalid-target"), false, "the redirect output reports the target, not the model");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
