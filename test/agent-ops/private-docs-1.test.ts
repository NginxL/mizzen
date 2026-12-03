// acc-029-private-docs-1: page, collection, and block visibility resolve inheritance, overrides, and redaction
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { build } from "../../src/pipeline/build.ts";
import { buildModel } from "../../src/model/build.ts";

/** Writes `files` under `root`, creating their folders. */
function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

const SITE = "https://example.test";
const PUBLIC = "public-canary-1899";
const PRIVATE = "private-canary-1899";
const INTERNAL = "internal-canary-1899";
const STAFF = "staff-canary-1899";
const FINANCE = "finance-canary-1899";
const REPORT = "report-canary-1899";

/** The fixture: a site default for staff, an internal collection, and pages that override both. */
function fixture(parent: string): { site: string; theme: string } {
  const theme = join(parent, "theme");
  tree(theme, {
    "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
    "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
  });
  const site = join(parent, "site");
  tree(site, {
    "mizzen.yml": [
      "title: Private docs",
      `url: ${SITE}`,
      "visibility: [staff]",
      "collections:",
      "  reports:",
      "    source: _data/reports.yml",
      "    template: _templates/report.md",
      "    permalink: /reports/{id}/",
      "    visibility: [internal]",
      "",
    ].join("\n"),
    "_data/navigation.yml": [
      "main:",
      "  - title: Home",
      "    url: /",
      "  - title: Public",
      "    url: /public/",
      "  - title: Private",
      "    url: /private/",
      "  - title: Internal",
      "    url: /internal/",
      "",
    ].join("\n"),
    "_data/reports.yml": [`- id: q1`, `  title: Quarter one`, `  secret: ${REPORT}`, ""].join("\n"),
    "_templates/report.md": ["---", "title: Report", "layout: doc", "---", "", REPORT, ""].join("\n"),
    "index.md": ["---", "title: Home", "layout: doc", "visibility: public", "---", "", PUBLIC, ""].join("\n"),
    "public.md": [
      "---",
      "title: Public page",
      "layout: doc",
      "visibility: public",
      "---",
      "",
      PUBLIC,
      "",
      ":::private",
      PRIVATE,
      ":::",
      "",
      ':::audience{name="internal"}',
      INTERNAL,
      ":::",
      "",
      ':::audience{name="staff finance"}',
      FINANCE,
      ":::",
      "",
    ].join("\n"),
    "private.md": ["---", "title: Private page", "layout: doc", "visibility: private", "---", "", PRIVATE, ""].join("\n"),
    "internal.md": ["---", "title: Internal page", "layout: doc", "visibility: [internal]", "---", "", INTERNAL, ""].join("\n"),
    "staff.md": ["---", "title: Staff page", "layout: doc", "---", "", STAFF, ""].join("\n"),
  });
  return { site, theme };
}

test("page, collection, and block visibility resolve inheritance, overrides, and redaction", async () => {
  const parent = mkdtempSync(join(tmpdir(), "private-docs-1-"));
  try {
    const { site, theme } = fixture(parent);

    const publicModel = await buildModel(site, { audience: [] });
    assert.deepEqual(
      publicModel.site.pages.filter((page) => page.kind === "doc").map((page) => page.url),
      ["/", "/public/"],
      "the public default contains only public pages",
    );
    assert.equal(publicModel.site.config.collections.reports, undefined, "the internal collection is not in the public config");
    assert.deepEqual(publicModel.site.access?.audience, []);

    const internalModel = await buildModel(site, { audience: ["internal"] });
    assert.deepEqual(
      internalModel.site.pages.filter((page) => page.kind === "doc").map((page) => page.url),
      ["/", "/internal/", "/public/", "/reports/q1/"],
      "an internal reader sees the internal page and the internal collection, not the site's staff default",
    );
    assert.deepEqual(internalModel.site.access?.audience, ["internal"]);

    const allModel = await buildModel(site, { audience: ["internal", "staff", "finance"] });
    const urls = allModel.site.pages.filter((page) => page.kind === "doc").map((page) => page.url);
    assert.ok(urls.includes("/staff/"), "a page with no rule inherits the site's staff audience");
    assert.ok(urls.includes("/private/") === false, "private stays private even for every audience");

    const out = join(parent, "out-public");
    const built = await build({ root: site, out, themeRoot: theme, defaultLayout: "doc", audience: [] });
    assert.equal(built.diagnostics.some((finding) => finding.severity === "error"), false, JSON.stringify(built.diagnostics));
    const publicHtml = readFileSync(join(out, "public/index.html"), "utf8");
    assert.match(publicHtml, new RegExp(PUBLIC));
    for (const canary of [PRIVATE, INTERNAL, STAFF, FINANCE, REPORT]) {
      assert.equal(publicHtml.includes(canary), false, `the public page leaked ${canary}`);
    }
    assert.equal(readFileSync(join(out, "index.html"), "utf8").includes(PUBLIC), true);
    assert.throws(() => readFileSync(join(out, "private/index.html")), /ENOENT/);
    assert.throws(() => readFileSync(join(out, "reports/q1/index.html")), /ENOENT/);

    const internalOut = join(parent, "out-internal");
    await build({ root: site, out: internalOut, themeRoot: theme, defaultLayout: "doc", audience: ["internal"] });
    const internalHtml = readFileSync(join(internalOut, "public/index.html"), "utf8");
    assert.match(internalHtml, new RegExp(INTERNAL), "the internal audience block is published to an internal reader");
    for (const canary of [PRIVATE, STAFF, FINANCE]) {
      assert.equal(internalHtml.includes(canary), false, `the internal page leaked ${canary}`);
    }
    assert.match(readFileSync(join(internalOut, "reports/q1/index.html"), "utf8"), new RegExp(REPORT));
    assert.throws(() => readFileSync(join(internalOut, "staff/index.html")), /ENOENT/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
