/** Every MCP tool a session calls reads the same finished build, even after the project changes under it. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { copyFixture, harness } from "../mcp-helpers.ts";

const old = { session: "gateway-old" };
const fresh = { session: "gateway-fresh" };

const init = (h: Awaited<ReturnType<typeof harness>>, meta: Record<string, string>) =>
  h.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "gateway", version: "1" }, _meta: meta }).then((response: any) => response.result);

const call = (h: Awaited<ReturnType<typeof harness>>, name: string, args: Record<string, unknown>, meta: Record<string, string>) =>
  h.rpc("tools/call", { name, arguments: args, _meta: meta }).then((response: any) => response.result);

test("a session keeps the same inputs after the project changes, and a new session sees the change", async () => {
  const h = await harness(copyFixture("docs-site"), { allowEdits: true });
  try {
    const first = await init(h, old);
    const pinned = first.capabilities.experimental.mizzen.snapshot as string;

    const file = join(h.root, "install.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\n\nA new paragraph.\n`, "utf8");
    writeFileSync(join(h.root, "extra.md"), "---\ntitle: Extra\n---\n# Extra\n\nFresh content.\n", "utf8");

    const second = await init(h, fresh);
    assert.equal(second.snapshotChanged, undefined);
    assert.notEqual(second.capabilities.experimental.mizzen.snapshot, pinned);

    for (const [name, args] of [
      ["get_page", { page: "/install/" }],
      ["search_docs", { query: "paragraph" }],
      ["list_pages", {}],
      ["get_diagnostics", {}],
      ["query_graph", { from: "page:install.md", nodes: 1 }],
    ] as const) {
      const answer = await call(h, name, args, old);
      assert.equal(answer.isError, undefined, name);
      assert.equal(answer._meta.snapshot, pinned, name);
    }

    assert.doesNotMatch(JSON.parse((await call(h, "get_page", { page: "/install/" }, old)).content[0].text).markdown, /A new paragraph\./);
    assert.match(JSON.parse((await call(h, "get_page", { page: "/install/" }, fresh)).content[0].text).markdown, /A new paragraph\./);

    const oldPages = JSON.parse((await call(h, "list_pages", {}, old)).content[0].text).pages.map((page: { url: string }) => page.url);
    const freshPages = JSON.parse((await call(h, "list_pages", {}, fresh)).content[0].text).pages.map((page: { url: string }) => page.url);
    assert.equal(oldPages.includes("/extra/"), false);
    assert.equal(freshPages.includes("/extra/"), true);

    const oldSearch = JSON.parse((await call(h, "search_docs", { query: "fresh" }, old)).content[0].text);
    const freshSearch = JSON.parse((await call(h, "search_docs", { query: "fresh" }, fresh)).content[0].text);
    assert.equal(oldSearch.results.some((hit: { url: string }) => hit.url === "/extra/"), false);
    assert.equal(freshSearch.results.some((hit: { url: string }) => hit.url === "/extra/"), true);

    const oldList = (await h.rpc("resources/list", { _meta: old })).result.resources.map((resource: { uri: string }) => resource.uri);
    const freshList = (await h.rpc("resources/list", { _meta: fresh })).result.resources.map((resource: { uri: string }) => resource.uri);
    assert.equal(oldList.some((uri: string) => uri.includes("/extra/")), false);
    assert.equal(freshList.some((uri: string) => uri.includes("/extra/")), true);

    const twin = freshList.find((uri: string) => uri.includes("/install/"));
    const oldTwin = (await h.rpc("resources/read", { uri: twin, _meta: old })).result.contents[0].text;
    const freshTwin = (await h.rpc("resources/read", { uri: twin, _meta: fresh })).result.contents[0].text;
    assert.doesNotMatch(oldTwin, /A new paragraph\./);
    assert.match(freshTwin, /A new paragraph\./);
  } finally {
    await h.close();
  }
});
