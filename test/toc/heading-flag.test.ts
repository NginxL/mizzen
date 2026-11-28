import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { stripHeadingFlags } from "../../src/markdown/heading-attrs.ts";
import { buildModel } from "../../src/model/build.ts";

/** A temporary site holding `files`. */
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "toc-flag-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** The one page of a site whose only file is `body`. */
async function pageOf(body: string) {
  const root = tree({ "mizzen.yml": "title: Flags\n", "page.md": `---\ntitle: Page\n---\n${body}` });
  const { site, diagnostics } = await buildModel(root);
  const page = site.pages.find((candidate) => candidate.source.file === "page.md");
  assert.ok(page, "the page is built");
  return { page, diagnostics };
}

test("{.no-toc} alone excludes the heading, keeps its anchor, and leaves no braces", async () => {
  const { page, diagnostics } = await pageOf("# Title\n\n## Skipped {.no-toc}\n\n## Kept\n");
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(
    page.headings.map((heading) => [heading.text, heading.id, heading.toc]),
    [["Title", "title", undefined], ["Skipped", "skipped", false], ["Kept", "kept", undefined]],
  );
  assert.ok(!("toc" in page.headings[2]!), "a heading without the flag has no toc key");
  assert.match(page.html, /<h2 id="skipped"[^>]*>Skipped<\/h2>/);
  assert.doesNotMatch(page.html, /[{}]|no-toc/);
  assert.doesNotMatch(page.markdown, /[{}]|no-toc/);
  assert.match(page.markdown, /^## Skipped$/m);
});

test("{#id .no-toc} sets the id and excludes the heading", async () => {
  const { page, diagnostics } = await pageOf("## Setup {#install .no-toc}\n\n## Other {.no-toc #other-id}\n");
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(
    page.headings.map((heading) => [heading.text, heading.id, heading.toc]),
    [["Setup", "install", false], ["Other", "other-id", false]],
  );
  assert.match(page.html, /<h2 id="install"[^>]*>Setup<\/h2>/);
  assert.doesNotMatch(page.html, /[{}]|no-toc/);
  assert.doesNotMatch(page.markdown, /no-toc/);
  assert.match(page.markdown, /^## Setup \{#install\}$/m, "the id stays in the twin, as it does for every heading");
});

test("Persian and Arabic headings keep their slug and lose the flag", async () => {
  const { page, diagnostics } = await pageOf("## نصب سریع {.no-toc}\n\n## التثبيت {.no-toc}\n\n## التثبيت\n");
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(
    page.headings.map((heading) => [heading.text, heading.id, heading.toc]),
    [["نصب سریع", "نصب-سریع", false], ["التثبيت", "التثبيت", false], ["التثبيت", "التثبيت-1", undefined]],
  );
  assert.doesNotMatch(page.html, /[{}]|no-toc/);
  assert.doesNotMatch(page.markdown, /[{}]|no-toc/);
});

test("an unknown flag stays literal text and is reported at the heading", async () => {
  const { page, diagnostics } = await pageOf("# Title\n\n## Odd {.nope}\n\n## Both {#both .no-toc .nope}\n");
  assert.equal(page.headings[1]?.toc, undefined);
  assert.equal(page.headings[1]?.text, "Odd {.nope}");
  assert.equal(page.headings[2]?.toc, undefined);
  assert.match(page.html, /Odd \{\.nope\}/);
  assert.deepEqual(
    diagnostics.map((diagnostic) => [diagnostic.id, diagnostic.severity, diagnostic.pos?.line]),
    [["toc.flag", "warning", 6], ["toc.flag", "warning", 8]],
  );
  assert.match(diagnostics[0]?.message ?? "", /"\.nope"/);
});

test("a heading with a plain {#id} and one without any block are unchanged", async () => {
  const { page, diagnostics } = await pageOf("## Plain {#custom}\n\n## Second Plain\n");
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(page.headings.map((heading) => heading.id), ["custom", "second-plain"]);
  assert.ok(page.headings.every((heading) => !("toc" in heading)));
  assert.match(page.markdown, /^## Plain \{#custom\}$/m);
});

test("the twin keeps fenced code and setext headings right", () => {
  const body = ["Setext {.no-toc}", "===", "", "```md", "## In a fence {.no-toc}", "```", "", "## Closed {.no-toc} ##", ""].join("\n");
  assert.equal(
    stripHeadingFlags(body),
    ["Setext", "===", "", "```md", "## In a fence {.no-toc}", "```", "", "## Closed ##", ""].join("\n"),
  );
  assert.equal(stripHeadingFlags("## Nothing here\n"), "## Nothing here\n");
});
