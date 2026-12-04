import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hugoImporter } from "../src/import/hugo/index.ts";
import { convertHugoPage, type HugoPageOptions } from "../src/import/hugo/page.ts";
import { readImportSource } from "../src/import/source.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/hugo-import/", import.meta.url));
const SOURCE = join(DIR, "source");

interface ExpectedPage {
  readonly destination: string;
  readonly contents: string;
  readonly frontMatter: readonly unknown[];
  readonly shortcodes: readonly unknown[];
}
interface Expected {
  readonly pages: Readonly<Record<string, ExpectedPage>>;
}

const expected = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as Expected;
const files = (readdirSync(SOURCE, { recursive: true }) as string[])
  .filter((path) => statSync(join(SOURCE, path)).isFile())
  .map((path) => path.replace(/\\/g, "/"));
const options: HugoPageOptions = { files, contentDir: "content", staticDir: "static" };
const taxonomies = [
  { name: "tags", line: 9 },
  { name: "categories", line: 10 },
];

/** One page converted from the source tree with the fixture's configuration. */
function convert(path: string): ReturnType<typeof convertHugoPage> {
  return convertHugoPage(path, readFileSync(join(SOURCE, path), "utf8"), taxonomies, options);
}

/** One page converted from inline text, for the small cases. */
function page(contents: string, path = "content/guide/index.md"): ReturnType<typeof convertHugoPage> {
  return convertHugoPage(path, contents, taxonomies, options);
}

test("the fixture pages convert to their pinned contents, front matter, and shortcodes", () => {
  for (const [path, expectedPage] of Object.entries(expected.pages)) {
    const converted = convert(path);
    assert.deepEqual(
      { destination: converted.destination, contents: converted.contents, frontMatter: converted.frontMatter, shortcodes: converted.shortcodes },
      expectedPage,
      path,
    );
  }
});

test("a page without front matter keeps its bytes unless it holds a shortcode", () => {
  assert.equal(page("# Home\n\nNothing to convert.\n", "content/index.md").contents, "# Home\n\nNothing to convert.\n");
  const converted = page('# Home\n\n{{< figure src="cover.png" >}}\n', "content/guide/index.md");
  assert.equal(converted.contents, '# Home\n\n![](cover.png)\n');
  assert.deepEqual(converted.shortcodes, [{ name: "figure", line: 3, state: "mapped" }]);
  assert.equal(converted.destination, "guide/index.md");
});

test("an unclosed front matter fence is left for the engine to report", () => {
  const contents = "---\ntitle: Half\n# Body\n";
  const converted = page(contents);
  assert.equal(converted.contents, contents);
  assert.deepEqual(converted.diagnostics, []);
});

test("a front matter block the import cannot read is an error and changes nothing", () => {
  for (const contents of ["---\ntitle: [\n---\n# Home\n", "---\n- a\n---\n# Home\n", '+++\ntitle = \n+++\n# Home\n']) {
    const converted = page(contents);
    assert.equal(converted.contents, contents);
    assert.deepEqual(converted.frontMatter, []);
    assert.deepEqual(converted.shortcodes, []);
    assert.deepEqual(
      converted.diagnostics.map((finding) => [finding.id, finding.severity]),
      [["hugo.front-matter", "error"]],
      contents,
    );
  }
});

test("draft false adds no key, and a non-boolean draft is kept as a comment", () => {
  const off = page("---\ntitle: Home\ndraft: false\n---\n# Home\n", "content/index.md");
  assert.equal(off.contents, "---\ntitle: Home\n---\n# Home\n");
  assert.deepEqual(off.frontMatter.map((key) => [key.key, key.state]), [
    ["title", "supported"],
    ["draft", "supported"],
  ]);
  const onlyOff = page("---\ndraft: false\n---\n# Home\n", "content/index.md");
  assert.equal(onlyOff.contents, "# Home\n");

  const invalid = page('---\ndraft: "yes"\n---\n# Home\n', "content/index.md");
  assert.equal(invalid.contents, '---\n# draft: yes\n---\n# Home\n');
  assert.deepEqual(invalid.diagnostics.map((finding) => [finding.id, finding.pos?.line]), [["hugo.front-matter", 2]]);
  assert.deepEqual(invalid.frontMatter.map((key) => [key.key, key.state]), [["draft", "unsupported"]]);
});

test("a shortcode inside fenced or inline code is not touched or reported", () => {
  const contents = ['```', '{{< figure src="cover.png" >}}', '```', "Inline `{{< youtube x >}}` stays.", ""].join("\n");
  const converted = page(contents);
  assert.equal(converted.contents, contents);
  assert.deepEqual(converted.shortcodes, []);
  assert.deepEqual(converted.diagnostics, []);
});

test("a figure without src, with a missing image, or with unmatched delimiters is left as written", () => {
  const noSrc = page("{{< figure >}}\n");
  assert.equal(noSrc.contents, "{{< figure >}}\n");
  assert.deepEqual(noSrc.shortcodes, [{ name: "figure", line: 1, state: "unmapped", reason: "the figure has no src" }]);

  const missing = page('{{< figure src="missing.png" >}}\n');
  assert.equal(missing.contents, '{{< figure src="missing.png" >}}\n');
  assert.deepEqual(missing.shortcodes, [{ name: "figure", line: 1, state: "unmapped", reason: "the asset is missing" }]);
  assert.deepEqual(missing.diagnostics.map((finding) => finding.id), ["hugo.asset-missing"]);

  const mixed = page("{{< figure src=\"cover.png\" %}}\n");
  assert.equal(mixed.contents, "{{< figure src=\"cover.png\" %}}\n");
  assert.deepEqual(mixed.shortcodes, [{ name: "figure", line: 1, state: "unmapped", reason: "the delimiters do not match" }]);
});

test("a figure maps a bare source, a single-quoted caption, a title, and a static file", () => {
  assert.equal(page("{{< figure src=cover.png caption='The cover' >}}\n").contents, "![The cover](cover.png)\n");
  assert.equal(page("{{< figure src=/images/logo.svg >}}\n").contents, "![](/images/logo.svg)\n");
  const external = page("{{< figure src=\"https://example.com/a.png\" title=\"A\" >}}\n");
  assert.equal(external.contents, '![](https://example.com/a.png "A")\n');
  assert.deepEqual(external.diagnostics, []);
});

test("a ref and relref map to a page link, and a missing or empty page is reported", () => {
  assert.equal(page('{{< ref "guide/index.md" >}}\n').contents, "[guide/index.md](/guide/index.md)\n");
  assert.equal(page('{{< ref "guide/setup#setup" >}}\n').contents, "[guide/setup.md#setup](/guide/setup.md#setup)\n");
  assert.equal(page("{{< relref guide/index >}}\n").contents, "[guide/index.md](/guide/index.md)\n");

  const missing = page('{{< ref "guide/gone.md" >}}\n');
  assert.equal(missing.contents, '{{< ref "guide/gone.md" >}}\n');
  assert.deepEqual(missing.shortcodes, [{ name: "ref", line: 1, state: "unmapped", reason: "the page is missing" }]);
  assert.deepEqual(missing.diagnostics.map((finding) => finding.id), ["hugo.page-missing"]);

  const empty = page("{{< ref >}}\n");
  assert.equal(empty.contents, "{{< ref >}}\n");
  assert.deepEqual(empty.shortcodes, [{ name: "ref", line: 1, state: "unmapped", reason: "the page is missing" }]);
});

test("an unknown shortcode is reported at its line and a closing form is not a form of its own", () => {
  const contents = "{{< youtube abc >}}\n{{% note %}}\nBody.\n{{% /note %}}\n";
  const converted = page(contents);
  assert.equal(converted.contents, contents);
  assert.deepEqual(converted.shortcodes, [
    { name: "youtube", line: 1, state: "unmapped", reason: "no Mizzen equivalent; it is left as written for a person" },
    { name: "note", line: 2, state: "unmapped", reason: "no Mizzen equivalent; it is left as written for a person" },
  ]);
  assert.deepEqual(converted.diagnostics.map((finding) => [finding.pos?.line, finding.pos?.column]), [
    [1, 1],
    [2, 1],
  ]);
});

test("a section's _index.md becomes the folder index", () => {
  assert.equal(page("# Section\n", "content/guide/_index.md").destination, "guide/index.md");
  assert.equal(page("# Home\n", "content/_index.md").destination, "index.md");
  assert.equal(page("# Page\n", "content/guide/setup.md").destination, "guide/setup.md");
});

test("the fixture importer keeps every page diagnostic in source order", async () => {
  const outcome = await hugoImporter.import(readImportSource(SOURCE));
  assert.deepEqual(
    outcome.diagnostics.filter((finding) => finding.pos?.file?.endsWith(".md")).map((finding) => [finding.id, finding.pos?.file, finding.pos?.line]),
    [
      ["hugo.taxonomy", "content/guide/setup.md", 3],
      ["hugo.asset-missing", "content/guide/setup.md", 9],
      ["hugo.shortcode", "content/guide/setup.md", 11],
      ["hugo.shortcode", "content/guide/setup.md", 17],
      ["hugo.front-matter", "content/posts/first.md", 3],
      ["hugo.taxonomy", "content/posts/first.md", 7],
      ["hugo.front-matter", "content/posts/first.md", 8],
      ["hugo.front-matter", "content/posts/first.md", 9],
    ],
  );
});
