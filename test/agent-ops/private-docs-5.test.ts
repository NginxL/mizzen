// acc-029-private-docs-5: machine-facing artifacts publish no private page, record, or reference
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { build } from "../../src/pipeline/build.ts";

/** Writes `files` under `root`, creating their folders. */
function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** Every file under `dir`, relative with `/`, sorted by path. */
function filesOf(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = base === "" ? entry.name : `${base}/${entry.name}`;
    if (entry.isDirectory()) out.push(...filesOf(join(dir, entry.name), path));
    else out.push(path);
  }
  return out.sort();
}

const PAGE_TITLE = "Confidential roadmap";
const PAGE = "private-page-canary-1929";
const RECORD_TITLE = "Secret person";
const RECORD = "private-record-canary-1929";
const FEED = "private-feed-canary-1929";

test("machine-facing artifacts publish no private page, record, or reference", async () => {
  const parent = mkdtempSync(join(tmpdir(), "private-docs-5-"));
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": [
        "title: Machines",
        "url: https://example.test",
        "collections:",
        "  people:",
        "    source: _data/people.yml",
        "    template: _templates/person.md",
        "    permalink: /people/{id}/",
        "    visibility: private",
        "    dates: [date]",
        "api:",
        "  version: v1",
        "  collections:",
        "    people:",
        "      fields: [title, secret]",
        "feeds:",
        "  people:",
        "    collection: people",
        "    date: date",
        "    formats: [atom, rss, json]",
        "",
      ].join("\n"),
      "_data/people.yml": ["- id: ada", "  title: Secret person", "  date: 2024-01-01", `  secret: ${FEED}`, ""].join("\n"),
      "_templates/person.md": ["---", "title: Person", "layout: doc", "---", "", RECORD, ""].join("\n"),
      "index.md": ["---", "title: Home", "layout: doc", "---", "", "Home", ""].join("\n"),
      "guide.md": ["---", "title: Guide", "layout: doc", "---", "", "Guide body", "", "[Roadmap](../private/)", ""].join("\n"),
      "private.md": [
        "---",
        "title: Confidential roadmap",
        "layout: doc",
        "visibility: private",
        "---",
        "",
        PAGE,
        "",
      ].join("\n"),
    });

    const out = join(parent, "out");
    const result = await build({ root: site, out, themeRoot: theme, defaultLayout: "doc" });
    assert.equal(result.diagnostics.some((finding) => finding.severity === "error"), false, JSON.stringify(result.diagnostics));

    const files = filesOf(out);
    const leaks = files.filter((path) => {
      const contents = readFileSync(join(out, path), "utf8");
      return [PAGE_TITLE, PAGE, RECORD_TITLE, RECORD, FEED, "/private/", "/people/ada/"].some((value) =>
        contents.includes(value),
      );
    });
    assert.deepEqual(leaks, [], `private data leaked into: ${leaks.join(", ")}`);

    for (const artifact of [
      "guide/index.html",
      "guide/index.json",
      "sourcemap.json",
      "llms.txt",
      "llms-full.txt",
      "sitemap.xml",
      "api/v1/index.json",
    ]) {
      assert.ok(files.includes(artifact), `${artifact} exists`);
    }
    assert.equal(files.some((path) => path.startsWith("people/")), false);
    assert.equal(files.some((path) => path.startsWith("feeds/")), false);
    assert.match(readFileSync(join(out, "guide/index.html"), "utf8"), /Guide body/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
