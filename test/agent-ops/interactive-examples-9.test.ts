/**
 * #1891: without JavaScript or a provider, the example is still a readable explanation and escaped code listing. The
 * descriptor gives the consumer the frame title and keyboard focus behavior.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { exampleSite, TRIANGLE_YAML } from "../interactive-examples-fixture.ts";

test("#1891 the static fallback lists the explanation and escaped code without a script or provider", async (t) => {
  const site = await exampleSite(t);
  await site.run();
  const example = await site.example();
  assert.ok(example);
  assert.equal(example.fallback.explanation, "A triangle drawn on a canvas.");
  assert.deepEqual(example.fallback.files.map((file) => file.path), ["index.html", "src/main.ts"]);

  const html = await readFile(join(site.out, "examples/triangle/fallback.html"), "utf8");
  assert.match(html, /^<figure class="mizzen-example" data-example-name="triangle">/);
  assert.match(html, /<figcaption>triangle<\/figcaption>/);
  assert.match(html, /<p>A triangle drawn on a canvas\.<\/p>/);
  assert.match(html, /<pre><code class="language-typescript" data-example-file="src\/main\.ts">/);
  assert.match(html, /&lt;!doctype html&gt;/, "the HTML file's code is escaped, not executed");
  assert.doesNotMatch(html, /<script|<iframe|stackblitz|codesandbox/i);
});

test("#1891 the frame descriptor supplies a title and keeps the frame keyboard-reachable", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("  fallback: A triangle drawn on a canvas.", "  fallback: A triangle drawn on a canvas.\n  embeds: [stackblitz]"),
  });
  await site.run();
  const example = await site.example();
  assert.ok(example);
  assert.deepEqual(example.frame, { title: "triangle example", tabIndex: 0, allow: "fullscreen" });
  assert.ok(example.embeds.some(({ active }) => active));
  assert.match(await readFile(join(site.out, "examples/triangle/fallback.html"), "utf8"), /<figure/);
});
