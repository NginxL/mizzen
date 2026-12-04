// acc-029-offline-export-5: internal page and heading links point at the exported page or anchor in print, PDF, and
// the bundle, external destinations stay explicit, and every local asset reference becomes a bundled path.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildModel } from "../../src/model/build.ts";
import { exportOffline } from "../../src/outputs/offline/export.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/offline-export/metadata", import.meta.url));

test("#1961 print and PDF links target the intended page or anchor and externals stay explicit", async () => {
  const { site } = await buildModel(FIXTURE);
  const result = await exportOffline(site, { root: FIXTURE, formats: ["pdf", "html"] });
  assert.deepEqual(result.problems, []);
  const print = String(result.files.find((file) => file.path === "print.html")?.contents);
  const asset = result.manifest.assets.find((entry) => entry.path === "assets/diagram.png");
  assert.ok(asset);
  assert.ok(print.includes(`src="${asset.bundlePath}"`), "the image points at its bundled bytes");
  assert.ok(!print.includes('src="/assets/diagram.png"'));
  assert.match(print, /href="#doc-2">Operate<\/a>/);
  assert.match(print, /href="#doc-1--requirements">Requirements<\/a>/);
  assert.match(print, /href="#doc-2--start">linked<\/a>/);
  assert.match(print, /href="https:\/\/example\.test\/spec"[^>]*class="export-external"/);

  const pdf = Buffer.from(result.files.find((file) => file.path === "book.pdf")?.contents as Uint8Array).toString("latin1");
  assert.match(pdf, /\/D \(doc-2\)/);
  assert.match(pdf, /\/D \(doc-1--requirements\)/);
  assert.match(pdf, /\/D \(doc-2--start\)/);
  assert.match(pdf, /\/URI \(https:\/\/example\.test\/spec\)/);
  assert.ok(!pdf.includes("/URI (../"), "no relative destination is mistaken for an external URL");
});
