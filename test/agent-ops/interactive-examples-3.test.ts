/**
 * #1883: the CodeSandbox payload carries the same pinned snapshot as StackBlitz, and a provider becomes an active link
 * or iframe only when the page opts into it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { exampleSite, TRIANGLE_YAML } from "../interactive-examples-fixture.ts";

test("#1883 CodeSandbox carries the same snapshot and dependency lock", async (t) => {
  const site = await exampleSite(t, {
    declaration: TRIANGLE_YAML.replace("  fallback: A triangle drawn on a canvas.", "  fallback: A triangle drawn on a canvas.\n  embeds: [stackblitz, codesandbox]"),
  });
  await site.run();
  const example = await site.example();
  assert.ok(example);
  const [stackblitz, codesandbox] = example.embeds;
  assert.equal(stackblitz?.provider, "stackblitz");
  assert.ok(codesandbox);
  assert.equal(codesandbox.provider, "codesandbox");
  assert.deepEqual(codesandbox.files, stackblitz?.files);
  assert.deepEqual(codesandbox.dependencies, stackblitz?.dependencies);
  assert.deepEqual(codesandbox.runtime, stackblitz?.runtime);
  assert.equal(codesandbox.parameters?.length, (codesandbox.parameters ?? "").length);
  assert.match(codesandbox.parameters ?? "", /^[A-Za-z0-9_-]+$/);
  assert.equal(codesandbox.url, `https://codesandbox.io/api/v1/sandboxes/define?parameters=${codesandbox.parameters}`);
  assert.equal(stackblitz?.active, true);
  assert.equal(codesandbox.active, true);
});

test("#1883 a provider is inactive unless the page opts in", async (t) => {
  const site = await exampleSite(t);
  await site.run();
  const example = await site.example();
  assert.ok(example);
  assert.equal(example.embeds.length, 2);
  for (const embed of example.embeds) {
    assert.equal(embed.active, false, `${embed.provider} is inactive`);
    assert.equal(embed.url, undefined, `${embed.provider} offers no active link`);
    assert.ok(Object.keys(embed.files).length > 0, "the inactive payload is still generated");
  }
  assert.equal(example.state, "unsupported");
});
