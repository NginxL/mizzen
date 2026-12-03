/** The session snapshot and as-of value: reads, search, edit proposals, and verification stay pinned to one build. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { copyFixture, harness } from "../mcp-helpers.ts";

const AS_OF = "2026-01-15";

test("changing the repository between calls leaves an existing session pinned", async () => {
  const h = await harness(copyFixture("docs-site"), { asOf: AS_OF, allowEdits: true });
  const session = "pinned";
  const meta = { session };
  try {
    const init = (await h.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "pin", version: "1" }, _meta: meta })).result;
    const pinned = init.capabilities.experimental.mizzen.snapshot as string;
    assert.match(pinned, /^snap:/);
    assert.equal(init.capabilities.experimental.mizzen.asOf, AS_OF);

    const page = (await h.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" }, _meta: meta })).result;
    assert.equal(page.isError, undefined);
    assert.equal(page._meta.snapshot, pinned);
    assert.equal(page._meta.asOf, AS_OF);

    const search = (await h.rpc("tools/call", { name: "search_docs", arguments: { query: "beacon" }, _meta: meta })).result;
    assert.equal(search._meta.snapshot, pinned);
    assert.equal(search._meta.asOf, AS_OF);

    const file = join(h.root, "install.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\n\nA new paragraph.\n`, "utf8");

    for (const [name, args] of [
      ["get_page", { page: "/install/" }],
      ["search_docs", { query: "beacon" }],
      ["get_block_source", { page: "/install/", text: "Beacon ships as a single binary" }],
      ["start_operation", { kind: "verify", input: {} }],
    ] as const) {
      const refused = (await h.rpc("tools/call", { name, arguments: args, _meta: meta })).result;
      assert.equal(refused.isError, true, name);
      assert.equal(refused.structuredContent.code, "snapshot-changed", name);
      assert.equal(refused._meta.asOf, AS_OF, name);
      assert.equal(refused.structuredContent.previousSnapshot, pinned, name);
    }

    const again = (await h.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "pin", version: "1" }, _meta: meta })).result;
    assert.equal(again.snapshotChanged, true);
    assert.equal(again.capabilities.experimental.mizzen.asOf, AS_OF);
    assert.notEqual(again.capabilities.experimental.mizzen.snapshot, pinned);

    const after = (await h.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" }, _meta: meta })).result;
    assert.equal(after._meta.snapshot, again.capabilities.experimental.mizzen.snapshot);
    assert.equal(after._meta.asOf, AS_OF);
    assert.match(JSON.parse(after.content[0].text).markdown, /A new paragraph\./);
  } finally {
    await h.close();
  }
});
