// acc-029-offline-export-1: a manifest pins its page selection, locale, version, audience and format, contains only
// items inside that scope, and two runs with the same input produce the same canonical bytes and snapshot.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildModel } from "../../src/model/build.ts";
import { canonicalJson, digest } from "../../src/outputs/offline/canonical.ts";
import { exportManifest } from "../../src/outputs/offline/manifest.ts";
import { guideNavigation, offlinePage, offlineSite } from "./offline-export-fixture.ts";

const PRIVATE = "private-canary-1953";

test("#1953 the manifest is bound to its audience, locale, formats and pages", async () => {
  const parent = mkdtempSync(join(tmpdir(), "offline-manifest-"));
  try {
    const { site } = offlineSite(parent, {
      "_data/navigation.yml": guideNavigation([
        ["Install", "/install/"],
        ["Security", "/security/"],
      ]),
      "install.md": offlinePage("Install", "Run the installer."),
      "security.md": offlinePage("Security", "The public summary.", ["visibility: [beta]"]),
      "secret.md": offlinePage("Secret", PRIVATE, ["visibility: private"]),
      "fa/index.md": offlinePage("راهنما", "متن", ["lang: fa"]),
    });

    const publicModel = await buildModel(site);
    const manifest = exportManifest(publicModel.site);
    assert.deepEqual(manifest.scope.audience, []);
    assert.equal(manifest.scope.locale, "en");
    assert.deepEqual(manifest.scope.formats, ["pdf", "html"]);
    assert.deepEqual(manifest.pages.map((page) => page.url), ["/install/"], "the default locale keeps only the default language");
    assert.ok(!canonicalJson(manifest).includes(PRIVATE), "the private page never enters the manifest");

    const betaModel = await buildModel(site, { audience: ["beta"] });
    const beta = exportManifest(betaModel.site, { formats: ["html"], asOf: "2026-05-01" });
    assert.deepEqual(beta.scope.audience, ["beta"]);
    assert.deepEqual(beta.scope.formats, ["html"]);
    assert.equal(beta.scope.asOf, "2026-05-01");
    assert.deepEqual(beta.pages.map((page) => page.url), ["/install/", "/security/"]);
    assert.ok(!canonicalJson(beta).includes(PRIVATE));

    const persian = exportManifest(betaModel.site, { locale: "fa" });
    assert.equal(persian.scope.locale, "fa");
    assert.deepEqual(persian.pages.map((page) => page.url), ["/fa/"]);
    assert.equal(persian.metadata.lang, "fa");

    const { snapshot, ...body } = manifest;
    assert.equal(snapshot, digest(body), "the snapshot is the canonical hash of every other field");
    assert.deepEqual(exportManifest(publicModel.site), manifest, "identical input gives identical bytes");
    assert.notEqual(beta.snapshot, manifest.snapshot, "a changed audience changes the snapshot");
    assert.notEqual(persian.snapshot, manifest.snapshot, "a changed selection changes the snapshot");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("#1953 a content change moves the page hash and the manifest snapshot", async () => {
  const parent = mkdtempSync(join(tmpdir(), "offline-manifest-change-"));
  try {
    const { site } = offlineSite(parent, { "install.md": offlinePage("Install", "First body.") });
    const before = exportManifest((await buildModel(site)).site);
    const page = before.pages[0];
    assert.equal(page?.source, "install.md");

    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(site, "install.md"), offlinePage("Install", "Second body."));
    const after = exportManifest((await buildModel(site)).site);
    assert.notEqual(after.pages[0]?.hash, page?.hash);
    assert.notEqual(after.snapshot, before.snapshot);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
