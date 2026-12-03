/** Snapshot and as-of: a session reads its pinned build, reports the same values, and never applies an edit to newer source. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { copyFixture, harness } from "../mcp-helpers.ts";

const AS_OF = "2026-01-15";
const META = { session: "pinned" };

test("a session stays on its pinned build and as-of, and an edit after a change is refused", async () => {
  const h = await harness(copyFixture("docs-site"), { asOf: AS_OF, allowEdits: true });
  try {
    const init = (await h.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "pin", version: "1" }, _meta: META })).result;
    const pinned = init.capabilities.experimental.mizzen.snapshot as string;
    assert.match(pinned, /^snap:/);
    assert.equal(init.capabilities.experimental.mizzen.asOf, AS_OF);

    const page = (await h.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" }, _meta: META })).result;
    assert.equal(page._meta.snapshot, pinned);
    assert.equal(page._meta.asOf, AS_OF);
    const block = (await h.rpc("tools/call", {
      name: "get_block_source",
      arguments: { page: "/install/", text: "Beacon ships as a single binary" },
      _meta: META,
    })).result;
    const source = JSON.parse(block.content[0].text);

    const file = join(h.root, "install.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\n\nA new paragraph.\n`, "utf8");

    const kept = (await h.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" }, _meta: META })).result;
    assert.equal(kept._meta.snapshot, pinned);
    assert.equal(kept._meta.asOf, AS_OF);
    assert.doesNotMatch(JSON.parse(kept.content[0].text).markdown, /A new paragraph\./);

    const search = (await h.rpc("tools/call", { name: "search_docs", arguments: { query: "paragraph" }, _meta: META })).result;
    assert.equal(search._meta.snapshot, pinned);
    assert.deepEqual(JSON.parse(search.content[0].text).results, []);

    const proposal = (await h.rpc("tools/call", {
      name: "propose_edit",
      arguments: {
        file: source.file,
        span: source.span,
        expected: source.text,
        beforeHash: source.beforeHash,
        replacement: "Beacon is one binary.",
      },
      _meta: META,
    })).result;
    assert.equal(proposal.isError, true);
    assert.equal(proposal.structuredContent.code, "snapshot-changed");
    assert.equal(proposal.structuredContent.retryable, true);
    assert.equal(proposal.structuredContent.previousSnapshot, pinned);
    assert.equal(proposal._meta.asOf, AS_OF);

    const resumed = (await h.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "pin", version: "1" }, _meta: META })).result;
    assert.equal(resumed.snapshotChanged, true);
    assert.equal(resumed.capabilities.experimental.mizzen.asOf, AS_OF);
    assert.notEqual(resumed.capabilities.experimental.mizzen.snapshot, pinned);

    const after = (await h.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" }, _meta: META })).result;
    assert.equal(after._meta.snapshot, resumed.capabilities.experimental.mizzen.snapshot);
    assert.match(JSON.parse(after.content[0].text).markdown, /A new paragraph\./);
  } finally {
    await h.close();
  }
});
