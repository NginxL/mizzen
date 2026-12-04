import assert from "node:assert/strict";
import { test } from "node:test";
import { lowerMdx } from "../src/markdown/mdx.ts";
import { markdownToHtml } from "../src/markdown/to-html.ts";

test("MDX lowers literal text without interpreting markup and preserves source spans", async () => {
  const body = 'import { Note } from "mizzen:components"\r\n\r\n<Note text="&lt;em&gt;literal&lt;/em&gt;" />\r\n\r\n`{ignored}`\r\n';
  const page = lowerMdx(body, "page.mdx", 5);
  assert.deepEqual(page.diagnostics, []);
  assert.ok(page.tree);
  const { html } = await markdownToHtml(page.tree, "page.mdx");
  assert.match(html, /<blockquote data-src="page\.mdx:7:1-7:\d+">/);
  assert.match(html, /literal/);
  assert.doesNotMatch(html, /<em>|mizzen:components/);
  assert.match(html, /<code>\{ignored\}<\/code>/);
  assert.equal(page.markdown.split("\n").length, body.split("\n").length);
});

test("MDX rejects unsupported syntax and remote sources at their original locations", () => {
  for (const [body, id] of [
    ['export const badge = "x"', "mdx.import"],
    ['import "https://example.invalid/ui.js"', "mdx.import"],
    ['<Badge label={"dynamic"} />', "mdx.component"],
    ['<Badge label="x" extra="y" />', "mdx.component"],
    ['<Badge', "mdx.syntax"],
    ['![Remote](//example.invalid/media.png)', "mdx.network"],
    ['[Invalid scheme](custom:target)', "mdx.url"],
  ] as const) {
    const page = lowerMdx(body, "page.mdx", 9);
    assert.equal(page.tree, undefined, body);
    assert.equal(page.diagnostics[0]?.id, id, body);
    assert.equal(page.diagnostics[0]?.pos?.line, 9, body);
  }
  assert.ok(lowerMdx('![Local][asset]\n\n[asset]: ./images/logo.png\n', "page.mdx", 1).tree);
  assert.ok(lowerMdx('[Website](https://example.invalid/)\n', "page.mdx", 1).tree);
});
