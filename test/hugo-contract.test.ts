import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HUGO_IMPORT_VERSION } from "../src/contracts/version.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/hugo-import/", import.meta.url));

interface Expected {
  readonly version: number;
  readonly configuration: {
    readonly version: number;
    readonly format: string;
    readonly file: string;
    readonly contentDir: string;
    readonly staticDir: string;
    readonly taxonomies: readonly unknown[];
    readonly settings: readonly { readonly state: string }[];
  };
  readonly pages: Readonly<Record<string, { readonly destination: string; readonly frontMatter: readonly unknown[]; readonly shortcodes: readonly unknown[] }>>;
  readonly assets: readonly (readonly [string, string])[];
  readonly unsupported: readonly (readonly [string, string])[];
  readonly diagnostics: readonly { readonly id: string; readonly file: string; readonly line: number }[];
  readonly rewritten: Readonly<Record<string, string>>;
}

const expected = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as Expected;

test("#1684 the fixture pins the version 1 Hugo import contract", () => {
  assert.equal(HUGO_IMPORT_VERSION, 1);
  assert.equal(expected.version, HUGO_IMPORT_VERSION);
  assert.equal(expected.configuration.version, HUGO_IMPORT_VERSION);
  assert.equal(expected.configuration.format, "mizzen-hugo-config");
  assert.equal(expected.configuration.file, "hugo.toml");
  assert.equal(expected.configuration.contentDir, "content");
  assert.equal(expected.configuration.staticDir, "static");
  assert.equal(expected.configuration.taxonomies.length, 2);
  assert.deepEqual(
    expected.configuration.settings.map((setting) => setting.state),
    ["supported", "supported", "unsupported", "supported", "supported", "unsupported", "unsupported", "unsupported", "unsupported"],
  );
});

test("#1684 the fixture carries the success and failure cases the contract names", () => {
  assert.deepEqual(Object.keys(expected.pages).sort(), [
    "content/_index.md",
    "content/guide/index.md",
    "content/guide/setup.md",
    "content/posts/first.md",
  ]);
  for (const page of Object.values(expected.pages)) {
    assert.match(page.destination, /\.md$/);
    assert.ok(page.frontMatter.length > 0, `${page.destination} records its front matter`);
  }
  const shortcodes = Object.values(expected.pages).flatMap((page) => page.shortcodes as readonly { readonly state: string }[]);
  assert.equal(shortcodes.filter((shortcode) => shortcode.state === "mapped").length, 3);
  assert.equal(shortcodes.filter((shortcode) => shortcode.state === "unmapped").length, 3);
  assert.deepEqual(expected.assets.map(([source]) => source), ["content/guide/cover.png", "static/images/logo.svg", "static/robots.txt"]);
  assert.equal(expected.unsupported.length, 4);
  assert.ok(expected.diagnostics.some((finding) => finding.id === "hugo.asset-missing"));
  assert.ok(expected.diagnostics.some((finding) => finding.id === "hugo.shortcode"));
  assert.ok(expected.diagnostics.some((finding) => finding.id === "hugo.taxonomy"));
  assert.ok(expected.diagnostics.some((finding) => finding.id === "hugo.front-matter"));
});

test("#1684 the pinned rewritten pages carry the base and the copied bundle image", () => {
  for (const contents of Object.values(expected.rewritten)) {
    assert.doesNotMatch(contents, /\]\(\/guide\/(?:index|setup)\.md/);
  }
  assert.match(expected.rewritten["content/guide/index.md"]!, /^!\[Cover\]\(\/handbook\/guide\/cover\.png\)$/m);
  assert.match(expected.rewritten["content/guide/index.md"]!, /^!\[The guide cover\]\(\/handbook\/guide\/cover\.png "Cover"\)$/m);
  assert.match(expected.rewritten["content/_index.md"]!, /\[guide\]\(\/handbook\/guide\/\)/);
});
