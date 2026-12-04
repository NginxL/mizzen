/**
 * #1882: an example's allowed files and settings become a StackBlitz payload. An unlisted or credential-named file is
 * never in the payload, and a normal build reaches no provider.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { exampleSite, TRIANGLE_YAML } from "../interactive-examples-fixture.ts";

test("#1882 a StackBlitz payload carries exactly the declared files and pinned settings", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("  fallback: A triangle drawn on a canvas.", "  fallback: A triangle drawn on a canvas.\n  embeds: [stackblitz]"),
  });
  const result = await site.run();
  assert.equal(result.diagnostics.filter(({ severity }) => severity === "error").length, 0);
  const example = await site.example();
  assert.ok(example);
  const embed = example.embeds.find(({ provider }) => provider === "stackblitz");
  assert.ok(embed);
  assert.equal(embed.active, true);
  assert.equal(embed.url, "https://stackblitz.com/run");
  assert.equal(embed.method, "POST");
  assert.deepEqual(Object.keys(embed.files), ["index.html", "src/main.ts"]);
  assert.equal(embed.fields?.["project[files][src/main.ts]"], example.files.find((file) => file.path === "src/main.ts")!.code);
  assert.equal(embed.fields?.["project[dependencies][three]"], "0.170.0");
  assert.equal(embed.fields?.["project[template]"], "node");
  assert.equal(embed.fields?.["project[title]"], "triangle");

  const payload = JSON.stringify(embed);
  assert.doesNotMatch(payload, /PRIVATE_TOKEN|private\.txt|not-for-publication/, "a private or unlisted file never reaches the payload");
  assert.doesNotMatch(payload, /notes\.md/, "an unlisted file never reaches the payload");
});

test("#1882 a credential-named file is refused instead of published", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("    - index.html", "    - index.html\n    - private.txt"),
  });
  const result = await site.run();
  const error = result.diagnostics.find(({ id }) => id === "example.invalid");
  assert.ok(error);
  assert.match(error.message, /private\.txt/);
  assert.match(error.message, /credential/);
  assert.equal(await site.example(), null);
});
