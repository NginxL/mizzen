import assert from "node:assert/strict";
import { test } from "node:test";
import { convertFrontMatter, liquidDiagnostics, readPage } from "../../src/import/jekyll/frontmatter.ts";

test("a page keeps its data keys, gains the exact permalink, and reports the keys it cannot carry", () => {
  const contents = [
    "---",
    "title: Setup",
    "layout: page",
    "sidebar: true",
    "image: /assets/orbit.svg",
    "---",
    "# Setup",
    "",
  ].join("\n");
  const converted = convertFrontMatter(contents, "guide/setup.md", "/guide/setup.html");

  assert.equal(
    converted.contents,
    [
      "---",
      'permalink: "/guide/setup.html"',
      "title: Setup",
      "#layout: page",
      "#sidebar: true",
      "image: /assets/orbit.svg",
      "---",
      "# Setup",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    converted.diagnostics.map((finding) => [finding.id, finding.pos?.line, finding.pos?.endColumn]),
    [
      ["import-jekyll.front-matter", 3, 12],
      ["import-jekyll.front-matter", 4, 13],
    ],
  );
  assert.match(converted.diagnostics[0]!.message, /`layout` has no Mizzen equivalent/u);
});

test("an existing permalink is replaced instead of repeated", () => {
  const converted = convertFrontMatter("---\ntitle: About\npermalink: /old/\n---\n# About\n", "about.md", "/about/");
  assert.equal(converted.contents, "---\npermalink: \"/about/\"\ntitle: About\n---\n# About\n");
  assert.deepEqual(converted.diagnostics, []);
});

test("a page without front matter, or with an unclosed one, is left for the engine to report", () => {
  assert.deepEqual(convertFrontMatter("# Home\n", "index.md", "/"), { contents: "# Home\n", diagnostics: [] });
  assert.deepEqual(convertFrontMatter("---\ntitle: Half\n", "half.md", "/half/"), {
    contents: "---\ntitle: Half\n",
    diagnostics: [],
  });
});

test("readPage names the body line and the permalink line, and carries the engine's YAML finding", () => {
  const page = readPage("---\ntitle: About\npermalink: /about/\n---\n# About\n", "about.md");
  assert.equal(page.data.title, "About");
  assert.equal(page.bodyLine, 5);
  assert.equal(page.permalinkLine, 3);
  assert.equal(page.diagnostics.length, 0);

  const broken = readPage("---\ntitle: [\n---\n# Broken\n", "broken.md");
  assert.equal(broken.diagnostics[0]?.id, "frontmatter.invalid-yaml");
  assert.equal(broken.permalinkLine, undefined);
});

test("Liquid tags and variables are reported at their columns, and a code fence is an example", () => {
  const contents = [
    "---",
    "title: Plugin page",
    "---",
    "# Plugin page",
    "",
    "{% include notice.md %} and {{ user.name }}",
    "",
    "```liquid",
    "{% seo %}",
    "```",
    "",
    "{%- if draft -%}",
    "{% endif %}",
    "",
  ].join("\n");
  const diagnostics = liquidDiagnostics(contents, "plugin-page.md");

  assert.deepEqual(
    diagnostics.map((finding) => [finding.id, finding.pos?.line, finding.pos?.column, finding.pos?.endColumn, finding.message]),
    [
      ["import-jekyll.liquid", 6, 1, 23, "Liquid tag `include` has no import equivalent; its source is kept for a person to convert."],
      ["import-jekyll.liquid", 6, 29, 43, "Liquid variable `user.name` has no import equivalent; its source is kept for a person to convert."],
      ["import-jekyll.liquid", 12, 1, 16, "Liquid tag `if` has no import equivalent; its source is kept for a person to convert."],
      ["import-jekyll.liquid", 13, 1, 11, "Liquid tag `endif` has no import equivalent; its source is kept for a person to convert."],
    ],
  );
});

test("a Liquid tag in an indented line is still reported at its real column", () => {
  const diagnostics = liquidDiagnostics("  {% include x.md %}\n", "page.md");
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0]?.pos?.column, 3);
  assert.equal(diagnostics[0]?.pos?.endColumn, 20);
});
