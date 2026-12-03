/** Capability negotiation: an incompatible contract is refused before any state changes, otherwise every gap is a named fallback. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CLIENT_CONTRACT_VERSION } from "../../src/clients/version.ts";
import { GATEWAY_SESSION_VERSION } from "../../src/contracts/version.ts";
import { copyFixture, harness } from "../mcp-helpers.ts";

const limitedHello = {
  protocolVersion: "2025-06-18",
  clientInfo: { name: "minimal-agent", version: "1" },
  capabilities: {
    experimental: {
      mizzen: {
        contractVersion: 1,
        capabilities: { tools: true, resources: false, notifications: false, progress: false, longRunningTasks: false, approvals: false, editing: false, cursors: false },
      },
    },
  },
};

test("a shared capability set is exchanged at initialize, and every gap comes back as a named fallback", async () => {
  const h = await harness(copyFixture("docs-site"), { allowEdits: true });
  try {
    const init = (await h.rpc("initialize", limitedHello)).result;
    const profile = init._meta.mizzen;
    assert.equal(profile.capabilities.tools, true);
    assert.equal(profile.capabilities.editing, false);
    assert.equal(profile.capabilities.cursors, false);
    const fallbacks = profile.fallbacks as readonly { capability: string; fallback: string }[];
    for (const capability of ["resources", "notifications", "progress", "long-running-tasks", "approvals", "editing", "cursors"]) {
      const entry = fallbacks.find((fallback) => fallback.capability === capability);
      assert.ok(entry !== undefined, `${capability} has a fallback`);
      assert.ok(entry.fallback.length > 0, `${capability} says what happens instead`);
    }

    const blockCall = (await h.rpc("tools/call", {
      name: "get_block_source",
      arguments: { page: "/install/", text: "Beacon ships as a single binary" },
    })).result;
    const block = JSON.parse(blockCall.content[0].text);
    const before = readFileSync(join(h.root, block.file), "utf8");
    const refused = (await h.rpc("tools/call", {
      name: "apply_edit",
      arguments: { file: block.file, span: block.span, expected: block.text, beforeHash: block.beforeHash, replacement: "Beacon is one binary." },
    })).result;
    assert.equal(refused.isError, true);
    assert.equal(refused.structuredContent.code, "client-editing-unavailable");
    assert.equal(refused.structuredContent.retryable, false);
    assert.match(refused.content[0].text, /propose_edit/);
    assert.equal(readFileSync(join(h.root, block.file), "utf8"), before);
  } finally {
    await h.close();
  }
});

test("a newer contract version is refused before any session or tool state changes", async () => {
  const h = await harness(copyFixture("docs-site"));
  try {
    const newer = (await h.rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: { experimental: { mizzen: { contractVersion: CLIENT_CONTRACT_VERSION + 1 } } },
    })) as any;
    assert.equal(newer.error.data.code, "contract-unsupported");
    assert.equal(newer.error.data.retryable, false);
    assert.equal(newer.error.data.supported, CLIENT_CONTRACT_VERSION);
    assert.equal(newer.error.data.problems[0].code, "client.version-newer");

    const newerSession = (await h.rpc("initialize", {
      protocolVersion: "2025-06-18",
      _meta: { mizzen: { sessionContractVersion: GATEWAY_SESSION_VERSION + 1 } },
    })) as any;
    assert.equal(newerSession.error.data.code, "contract-unsupported");
    assert.equal(newerSession.error.data.supported, GATEWAY_SESSION_VERSION);
    assert.equal(newerSession.error.data.retryable, false);

    const broken = (await h.rpc("initialize", {
      protocolVersion: "2025-06-18",
      _meta: { mizzen: { sessionContractVersion: "1" } },
    })) as any;
    assert.equal(broken.error.data.code, "contract-unsupported");

    const good = (await h.rpc("initialize", limitedHello)).result;
    assert.equal(good.capabilities.experimental.mizzen.sessionContractVersion, GATEWAY_SESSION_VERSION);
    const page = (await h.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" } })).result;
    assert.equal(page.isError, undefined);
  } finally {
    await h.close();
  }
});
