// acc-029-offline-export-4: document metadata and bookmarks derive from site metadata and navigation, repeat
// identically, and contain no local path or implicit clock value.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildModel } from "../../src/model/build.ts";
import { exportOffline } from "../../src/outputs/offline/export.ts";
import { exportManifest } from "../../src/outputs/offline/manifest.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/offline-export/metadata", import.meta.url));

test("#1956 metadata and bookmarks derive from the site and its navigation, never from the clock or a path", async () => {
  const { site, diagnostics } = await buildModel(FIXTURE);
  assert.deepEqual(diagnostics, []);
  const manifest = exportManifest(site, { version: "9.9.9", formats: ["html"] });
  assert.deepEqual(manifest.metadata, {
    title: "Field Manual",
    lang: "en",
    version: "9.9.9",
    description: "Two pages that become a book.",
  });
  assert.deepEqual(manifest.pages.map((page) => page.url), ["/guide/install/", "/guide/operate/"]);

  const outline = manifest.bookmarks.map((bookmark) => `${bookmark.level}:${bookmark.title}:${bookmark.anchor}`);
  assert.deepEqual(outline, [
    "0:Install:doc-1",
    "1:Requirements:requirements",
    "1:Steps:steps",
    "0:Operate:doc-2",
    "1:Start:start",
    "2:Check:check",
  ]);

  const text = JSON.stringify(manifest);
  assert.ok(!text.includes(FIXTURE), "no local path enters the metadata");
  assert.ok(!/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text), "no clock value enters the metadata");
  assert.deepEqual(exportManifest(site, { version: "9.9.9", formats: ["html"] }), manifest, "repeated exports match");
});

test("#1956 the print table of contents links both pages and their headings in reading order", async () => {
  const { site } = await buildModel(FIXTURE);
  const result = await exportOffline(site, { root: FIXTURE, formats: ["html"] });
  const print = String(result.files.find((file) => file.path === "print.html")?.contents);
  const toc = print.slice(print.indexOf('<nav class="export-toc"'), print.indexOf("</nav>"));
  assert.match(toc, /href="#doc-1">Install/);
  assert.match(toc, /href="#doc-1--requirements">Requirements/);
  assert.match(toc, /href="#doc-2">Operate/);
  assert.match(toc, /href="#doc-2--check">Check/);
  assert.ok(toc.indexOf("Install") < toc.indexOf("Operate"), "the contents follow the page order");
  assert.ok(!toc.includes("data-"), "the contents carries no build detail");

  const other = await exportOffline(site, { root: FIXTURE, formats: ["html"] });
  assert.equal(String(other.files.find((file) => file.path === "print.html")?.contents), print);
});
