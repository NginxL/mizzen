/** End to end through the public server: establish, negotiate, read a pinned snapshot, and reconnect without moving. */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { AccessPolicy } from "../../src/contracts/permissions.ts";
import { defaultAccessPolicy } from "../../src/permissions/policy.ts";
import { copyFixture, harness } from "../mcp-helpers.ts";

const meta = { session: "gateway-e2e" };
const policy: AccessPolicy = { ...defaultAccessPolicy("site"), read: { public: true, audiences: [], pages: ["/install/"] } };

const hello = { protocolVersion: "2025-06-18", clientInfo: { name: "gateway-e2e", version: "1" }, _meta: meta };

test("a reconnected session keeps its pinned snapshot and policy lock, and never moves silently", async () => {
  const root = copyFixture("docs-site");
  const first = await harness(root, { access: policy });
  let pinned = "";
  try {
    const init = (await first.rpc("initialize", hello)).result;
    pinned = init.capabilities.experimental.mizzen.snapshot;
    assert.match(pinned, /^snap:/);
    assert.equal(init.capabilities.experimental.mizzen.contractVersion, 1);
    assert.equal(init.capabilities.experimental.mizzen.sessionContractVersion, 1);

    const page = (await first.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" }, _meta: meta })).result;
    assert.equal(page._meta.snapshot, pinned);

    // A second server over the same folder is the reconnect: same session, same pinned build, same policy lock.
    const second = await harness(root, { access: policy });
    try {
      const reconnected = (await second.rpc("initialize", hello)).result;
      assert.equal(reconnected.snapshotChanged, undefined);
      assert.equal(reconnected.capabilities.experimental.mizzen.snapshot, pinned);
      const again = (await second.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" }, _meta: meta })).result;
      assert.equal(again._meta.snapshot, pinned);

      // A new snapshot is offered, never adopted: the session keeps its own until it resumes.
      const file = join(root, "install.md");
      writeFileSync(file, `${readFileSync(file, "utf8")}\n\nA new paragraph.\n`, "utf8");
      const fresh = (await second.rpc("initialize", hello)).result;
      assert.equal(fresh.snapshotChanged, true);
      const beforeResume = (await second.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" }, _meta: meta })).result;
      assert.equal(beforeResume._meta.snapshot, fresh.capabilities.experimental.mizzen.snapshot);
      assert.match(JSON.parse(beforeResume.content[0].text).markdown, /A new paragraph\./);
    } finally {
      await second.close();
    }

    // A server serving another policy refuses the same session instead of reinterpreting it.
    const third = await harness(root);
    try {
      const changed = (await third.rpc("initialize", hello)) as any;
      assert.equal(changed.error.data.code, "policy-lock");
      assert.equal(changed.error.data.retryable, false);
    } finally {
      await third.close();
    }
  } finally {
    await first.close();
  }
});
