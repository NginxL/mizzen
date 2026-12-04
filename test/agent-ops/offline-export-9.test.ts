// acc-029-offline-export-9: a large export is processed in bounded chunks, and a page or asset over its limit, or a
// missing file, is reported with a clear diagnostic; a partial export never writes a bundle or a successful receipt.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/index.ts";
import { buildModel } from "../../src/model/build.ts";
import { exportOffline } from "../../src/outputs/offline/export.ts";
import { offlinePage, offlineSite } from "./offline-export-fixture.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/offline-export/metadata", import.meta.url));

test("#1964 chunked exports write the same bytes and report a complete receipt", async () => {
  const { site } = await buildModel(FIXTURE);
  const whole = await exportOffline(site, { root: FIXTURE, formats: ["html"] });
  const chunked = await exportOffline(site, { root: FIXTURE, formats: ["html"], chunkSize: 1 });
  assert.equal(whole.complete, true);
  assert.deepEqual(whole.problems, []);
  assert.equal(chunked.complete, true);
  assert.equal(chunked.files.length, whole.files.length);
  whole.files.forEach((file, index) => {
    const other = chunked.files[index]!;
    assert.equal(other.path, file.path);
    const bytes = (value: string | Uint8Array): string => (typeof value === "string" ? value : Buffer.from(value).toString("base64"));
    assert.equal(bytes(other.contents), bytes(file.contents), `${file.path} is identical at every chunk size`);
  });
  const receipt = JSON.parse(String(whole.files.find((file) => file.path === "offline-export-receipt.json")?.contents)) as {
    complete: boolean;
    problems: unknown[];
  };
  assert.equal(receipt.complete, true);
  assert.deepEqual(receipt.problems, []);
});

test("#1964 a page or asset over its bound fails with a diagnostic and writes no artifact", async () => {
  const parent = mkdtempSync(join(tmpdir(), "offline-bounds-"));
  try {
    const { site, theme } = offlineSite(parent, {
      "one.md": offlinePage("One", "First."),
      "two.md": offlinePage("Two", "Second."),
    });
    const cases: readonly [string[], string][] = [
      [["--max-pages", "1"], "export.page-budget"],
      [["--max-asset-bytes", "4"], "export.asset-budget"],
    ];
    // The fixture above has no asset; add one that the page references.
    mkdirSync(join(site, "assets"), { recursive: true });
    writeFileSync(join(site, "assets", "chart.png"), Buffer.alloc(64, 1));
    writeFileSync(join(site, "one.md"), offlinePage("One", '<img src="/assets/chart.png">'));
    for (const [flags, code] of cases) {
      const out = join(parent, `out-${code}`);
      const errors: string[] = [];
      const status = await main(["export", site, "--theme", theme, "--out", out, "--format", "html", ...flags], {
        log: () => {},
        error: (message) => errors.push(message),
      });
      assert.equal(status, 1, `${code} exits 1`);
      assert.ok(errors.join("\n").includes(code), `${code} is reported: ${errors.join(" ")}`);
      assert.equal(existsSync(out), false, "a failed export leaves no bundle behind");
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
