// acc-029-offline-export-6: every local image and font is embedded from the site's own files with its digest and
// recorded license, nothing is fetched over the network, and a missing asset fails the export instead of shipping it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.ts";
import { buildModel } from "../../src/model/build.ts";
import { exportOffline } from "../../src/outputs/offline/export.ts";
import { offlinePage, offlineSite } from "./offline-export-fixture.ts";

const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

test("#1957 local images and fonts are embedded with digests and licenses and nothing is fetched", async () => {
  const parent = mkdtempSync(join(tmpdir(), "offline-assets-"));
  const realFetch = globalThis.fetch;
  const fetched: string[] = [];
  globalThis.fetch = ((input: unknown) => {
    fetched.push(String(input));
    throw new Error("offline export must not fetch");
  }) as typeof fetch;
  try {
    const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03]);
    const font = Buffer.from("wOF2 fixture font bytes");
    const { site } = offlineSite(parent, {});
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(site, "assets"), { recursive: true });
    writeFileSync(join(site, "assets", "icon.png"), image);
    writeFileSync(join(site, "assets", "icon.png.license"), "CC-BY-4.0\nPhoto: Example\n");
    writeFileSync(join(site, "assets", "manual.woff2"), font);
    writeFileSync(join(site, "assets", "manual.woff2.license"), "OFL-1.1\n");
    writeFileSync(
      join(site, "install.md"),
      offlinePage(
        "Install",
        [
          '<p><img src="/assets/icon.png" alt="Icon"></p>',
          '<p><img src="https://cdn.example.test/remote.png" alt="Remote"></p>',
          '<style>@font-face { font-family: "Manual"; src: url(/assets/manual.woff2) format("woff2"); }</style>',
          "Read the handbook.",
        ].join("\n"),
      ),
    );

    const { site: model } = await buildModel(site);
    const result = await exportOffline(model, { root: site, formats: ["html"] });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(fetched, [], "the export fetched nothing");

    const asset = result.manifest.assets.find((entry) => entry.path === "assets/icon.png");
    assert.ok(asset);
    assert.equal(asset.sha256, sha(image));
    assert.equal(asset.bytes, image.byteLength);
    assert.match(asset.license ?? "", /CC-BY-4\.0/);
    assert.match(asset.bundlePath, /^assets\/[0-9a-f]{64}-icon\.png$/);

    const fontEntry = result.manifest.fonts.find((entry) => entry.path === "assets/manual.woff2");
    assert.ok(fontEntry);
    assert.equal(fontEntry.family, "Manual");
    assert.equal(fontEntry.sha256, sha(font));
    assert.match(fontEntry.license ?? "", /OFL-1\.1/);
    assert.ok(!result.manifest.assets.some((entry) => entry.path.includes("remote")), "an external image is not embedded");

    const paths = result.files.map((file) => file.path);
    assert.ok(paths.includes(asset.bundlePath), "the image bytes travel in the bundle");
    assert.ok(paths.includes(`${asset.bundlePath}.license`), "the image license travels beside it");
    assert.ok(paths.includes(fontEntry.bundlePath));
    assert.ok(paths.includes(`${fontEntry.bundlePath}.license`));
    const licensed = result.files.find((file) => file.path === `${asset.bundlePath}.license`);
    assert.match(String(licensed?.contents), /Photo: Example/);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(parent, { recursive: true, force: true });
  }
});

test("#1957 a page that names a missing asset fails the export and writes no bundle", async () => {
  const parent = mkdtempSync(join(tmpdir(), "offline-assets-missing-"));
  try {
    const { site, theme } = offlineSite(parent, {
      "install.md": offlinePage("Install", '<img src="/assets/gone.png" alt="Gone">'),
    });
    const out = join(parent, "out");
    const errors: string[] = [];
    const code = await main(["export", site, "--theme", theme, "--out", out, "--format", "html"], {
      log: () => {},
      error: (message) => errors.push(message),
    });
    assert.equal(code, 1);
    assert.match(errors.join("\n"), /export\.asset-missing/);
    assert.match(errors.join("\n"), /assets\/gone\.png/);
    assert.equal(existsSync(out), false, "a failed asset leaves no bundle claiming success");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
