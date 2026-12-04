// acc-029-offline-export-2: print-ready HTML follows the declared page order, breaks between pages, keeps readable
// content without interactive widgets, and writes nothing when the site has errors.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.ts";
import { buildModel } from "../../src/model/build.ts";
import { exportOffline } from "../../src/outputs/offline/export.ts";
import { printableBody } from "../../src/outputs/offline/print.ts";
import { guideNavigation, offlinePage, offlineSite } from "./offline-export-fixture.ts";

test("#1955 print HTML follows the reading order and drops interactive controls", async () => {
  const parent = mkdtempSync(join(tmpdir(), "offline-print-"));
  try {
    const { site } = offlineSite(parent, {
      "_data/navigation.yml": guideNavigation([
        ["Install", "/install/"],
        ["Configure", "/configure/"],
      ]),
      "install.md": offlinePage(
        "Install",
        [
          "## Download",
          "",
          "Run the installer, then open the dashboard.",
          "",
          "<button onclick=\"run()\">Run</button>",
          "<script>alert('interactive')</script>",
          "<form><input name=\"q\"><button>Search</button></form>",
          "<video src=\"https://example.test/demo.mp4\"></video>",
        ].join("\n"),
      ),
      "configure.md": offlinePage("Configure", "Set the options."),
    });
    const { site: model } = await buildModel(site);
    const result = await exportOffline(model, { root: site, formats: ["html"] });
    const print = result.files.find((file) => file.path === "print.html");
    assert.ok(print !== undefined);
    const html = String(print.contents);

    const sections = [...html.matchAll(/<section class="export-page" id="doc-(\d+)" data-url="([^"]+)">/g)].map(
      (match) => `${match[1]}:${match[2]}`,
    );
    assert.deepEqual(
      sections,
      result.manifest.pages.map((page, index) => `${index + 1}:${page.url}`),
      "sections follow the manifest's declared order",
    );
    assert.match(html, /<nav class="export-toc"/);
    assert.match(html, /href="#doc-1"/);
    assert.match(html, /page-break-before: always/);

    for (const tag of ["script", "button", "form", "input", "select", "textarea"]) {
      assert.ok(!html.toLowerCase().includes(`<${tag}`), `print output has no <${tag}>`);
    }
    assert.ok(!html.includes("onclick"), "inline handlers are removed");
    assert.match(html, /Media: <a href="https:\/\/example\.test\/demo\.mp4"[^>]*>/, "embedded media becomes a link");
    assert.match(html, /Run the installer/, "the readable body stays");
    assert.match(html, /<h1 class="export-page-title">Install<\/h1>/);
    assert.ok(!html.includes(parent), "no local path enters the document");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("#1955 the export command writes the same print bytes twice and refuses a broken site", async () => {
  const parent = mkdtempSync(join(tmpdir(), "offline-print-cli-"));
  try {
    const { site, theme } = offlineSite(parent, {
      "install.md": offlinePage("Install", "Run the installer."),
    });
    const read = (out: string): string => readFileSync(join(out, "print.html"), "utf8");
    const logs: string[] = [];
    const errors: string[] = [];
    const io = { log: (message: string) => logs.push(message), error: (message: string) => errors.push(message) };

    const first = join(parent, "first");
    const second = join(parent, "second");
    assert.equal(await main(["export", site, "--theme", theme, "--out", first, "--format", "html"], io), 0);
    assert.equal(await main(["export", site, "--theme", theme, "--out", second, "--format", "html"], io), 0);
    assert.deepEqual(errors, []);
    assert.equal(read(first), read(second), "two exports of one site have the same bytes");
    assert.match(logs.join("\n"), /1 pages, snapshot [0-9a-f]{12}/);

    const broken = join(parent, "broken");
    writeFileSync(join(site, "bad.md"), offlinePage("Bad", "x", ["visibility: everyone"]));
    const failure: string[] = [];
    assert.equal(
      await main(["export", site, "--theme", theme, "--out", broken, "--format", "html"], { log: () => {}, error: (m) => failure.push(m) }),
      1,
    );
    assert.ok(failure.join("\n").includes("page.visibility"));
    assert.equal(existsSync(broken), false, "no bundle is written for a failed export");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("#1955 a handler attribute is removed without cutting a quoted value", () => {
  assert.equal(printableBody('<p onclick="alert(1)">Read</p>'), "<p>Read</p>");
  assert.equal(printableBody('<p title="a > b" onmouseover="x">Read</p>'), '<p title="a > b">Read</p>');
  assert.equal(printableBody('<p data-on="kept">Read</p>'), '<p data-on="kept">Read</p>');
});
