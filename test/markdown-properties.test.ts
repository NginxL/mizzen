import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { parseMarkdown } from "../src/markdown/parse.ts";

test("Markdown parsing is deterministic and keeps top-level source positions in bounds", async () => {
  const markdown = fc.array(
    fc.oneof(fc.string({ unit: "grapheme", maxLength: 60 }), fc.constantFrom("# ", "~~~", ":::note", "> ", "\r\n", "\n")),
    { maxLength: 20 },
  ).map((parts) => parts.join(""));

  await fc.assert(fc.asyncProperty(markdown, async (body) => {
    const parsed = await parseMarkdown(body);
    assert.deepEqual(await parseMarkdown(body), parsed);
    for (const { position } of parsed.children) {
      if (position?.start.offset === undefined || position.end.offset === undefined) continue;
      assert.ok(position.start.offset >= 0);
      assert.ok(position.start.offset <= position.end.offset);
      assert.ok(position.end.offset <= body.length);
    }
  }), { seed: 15023, numRuns: 100 });
});
