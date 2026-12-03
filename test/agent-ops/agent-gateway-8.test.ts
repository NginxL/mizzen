/** Project isolation: one gateway serves one project, and a policy-hidden page never reaches a result or an error. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { AccessPolicy } from "../../src/contracts/permissions.ts";
import { defaultAccessPolicy } from "../../src/permissions/policy.ts";
import { copyFixture, harness } from "../mcp-helpers.ts";

const policy: AccessPolicy = {
  ...defaultAccessPolicy("site"),
  read: { public: true, audiences: [], pages: ["/install/"] },
};

const hello = (project: unknown) => ({
  protocolVersion: "2025-06-18",
  clientInfo: { name: "gateway", version: "1" },
  _meta: { session: "project", mizzen: { project } },
});

test("a gateway serves its own project and refuses another without echoing it", async () => {
  const h = await harness(copyFixture("docs-site"), { project: "atlas" });
  try {
    const own = (await h.rpc("initialize", hello("atlas"))).result;
    assert.equal(own.capabilities.experimental.mizzen.project, "atlas");

    const other = (await h.rpc("initialize", hello("orion"))) as any;
    assert.equal(other.error.data.code, "project-forbidden");
    assert.equal(other.error.data.retryable, false);
    assert.doesNotMatch(JSON.stringify(other), /orion/);
    assert.match(other.error.message, /atlas/);

    const described = (await h.rpc("initialize", hello({ id: "orion" }))) as any;
    assert.equal(described.error.data.code, "project-forbidden");

    const read = (await h.rpc("tools/call", {
      name: "get_page",
      arguments: { page: "/install/" },
      _meta: { session: "project", mizzen: { project: "orion" } },
    })) as any;
    assert.equal(read.error.data.code, "project-forbidden");
    assert.doesNotMatch(JSON.stringify(read), /orion/);
  } finally {
    await h.close();
  }
});

test("pages outside the policy are absent from reads, search, resources, and error metadata", async () => {
  const h = await harness(copyFixture("docs-site"), { access: policy });
  try {
    const init = (await h.rpc("initialize", hello("default"))).result;
    assert.equal(init.capabilities.experimental.mizzen.project, "default");

    const pages = (await h.rpc("tools/call", { name: "list_pages", arguments: {} })).result;
    const urls = JSON.parse(pages.content[0].text).pages.map((page: { url: string }) => page.url);
    assert.deepEqual(urls, ["/install/"]);

    const search = JSON.parse((await h.rpc("tools/call", { name: "search_docs", arguments: { query: "beacon" } })).result.content[0].text);
    assert.ok(search.results.length > 0);
    assert.ok(search.results.every((hit: { url: string }) => hit.url === "/install/"));

    const resources = (await h.rpc("resources/list")).result.resources.map((resource: { uri: string }) => resource.uri);
    assert.equal(resources.some((uri: string) => uri.includes("/quickstart/")), false);
    assert.equal(resources.some((uri: string) => uri.includes("/install/")), true);

    const denied = (await h.rpc("tools/call", { name: "get_page", arguments: { page: "/quickstart/" } })) as any;
    assert.equal(denied.result.isError, true);
    assert.equal(denied.result.structuredContent.code, "unknown-page");
    assert.doesNotMatch(JSON.stringify(denied.result.structuredContent), /quickstart\.md/);

    const missing = (await h.rpc("tools/call", { name: "get_block_source", arguments: { page: "/quickstart/", text: "anything" } })) as any;
    assert.equal(missing.result.isError, true);
    assert.doesNotMatch(JSON.stringify(missing.result._meta), /quickstart\.md/);
    assert.doesNotMatch(JSON.stringify(missing.result.structuredContent), /quickstart\.md/);
  } finally {
    await h.close();
  }
});

test("a pinned session keeps reading its retained build under the same policy", async () => {
  const root = copyFixture("docs-site");
  const h = await harness(root, { access: policy });
  try {
    const init = (await h.rpc("initialize", hello("default"))).result;
    const pinned = init.capabilities.experimental.mizzen.snapshot as string;
    const file = join(root, "install.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\n\nA new paragraph.\n`, "utf8");

    const page = (await h.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" } })).result;
    assert.equal(page._meta.snapshot, pinned);
    assert.doesNotMatch(JSON.parse(page.content[0].text).markdown, /A new paragraph\./);

    const block = (await h.rpc("tools/call", { name: "get_block_source", arguments: { page: "/install/", text: "Beacon ships as a single binary" } })).result;
    assert.equal(block.isError, undefined);

    const stale = (await h.rpc("tools/call", { name: "get_stale_pages", arguments: {} })).result;
    assert.equal(stale.isError, undefined);

    const resources = (await h.rpc("resources/list")).result.resources.map((resource: { uri: string }) => resource.uri);
    assert.equal(resources.some((uri: string) => uri.includes("/install/")), true);
    assert.equal(resources.some((uri: string) => uri.includes("/quickstart/")), false);
  } finally {
    await h.close();
  }
});
