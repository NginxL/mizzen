// acc-029-client-compatibility-7: the highest shared protocol version is negotiated, and no shared version is refused with an upgrade path and unchanged state.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { copyFixture, harness } from "../mcp-helpers.ts";

function files(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".mizzen") {
          out.push(`${relative(root, path)}/`);
          continue;
        }
        walk(path);
      } else {
        out.push(relative(root, path));
      }
    }
  };
  walk(root);
  return out.sort();
}

test("the highest shared protocol version is selected from the client's list", { timeout: 180_000 }, async () => {
  const server = await harness(copyFixture("docs-site"));
  try {
    const hello = {
      protocolVersion: "2024-11-05",
      clientInfo: { name: "multi-version", version: "1" },
      capabilities: { experimental: { mizzen: { contractVersion: 1, protocolVersions: ["2024-11-05", "2025-03-26"] } } },
    };
    const init = (await server.rpc("initialize", hello)).result;
    assert.equal(init.protocolVersion, "2025-03-26");
    assert.deepEqual(init._meta.mizzen.problems, []);
  } finally {
    await server.close();
  }
});

test("no shared version is refused with the upgrade path and leaves session and task state unchanged", { timeout: 180_000 }, async () => {
  const root = copyFixture("docs-site");
  const server = await harness(root);
  try {
    const before = files(root);
    const refused = (await server.rpc("initialize", {
      protocolVersion: "1999-01-01",
      clientInfo: { name: "ancient", version: "1" },
      capabilities: { experimental: { mizzen: { contractVersion: 1, protocolVersions: ["1999-01-01"] } } },
    })) as { error: { code: number; data: { code: string; message: string } } };
    assert.equal(refused.error.code, -32602);
    assert.equal(refused.error.data.code, "client.protocol-version-unsupported");
    assert.match(refused.error.data.message, /upgrade the client to one of 2025-06-18, 2025-03-26, 2024-11-05/);
    assert.deepEqual(files(root), before, "the refused client wrote no session or task state");

    // The same server still accepts a compatible client afterward.
    const ok = (await server.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "current", version: "1" } })).result;
    assert.equal(ok.protocolVersion, "2025-06-18");
  } finally {
    await server.close();
  }
});
