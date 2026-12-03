// acc-029-client-compatibility-4: an older client gets an explicit supported path when streamed answers or multi-repository work is unavailable.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkClientRequirements } from "../../src/clients/descriptor.ts";
import { detectClient } from "../../src/clients/detect.ts";
import type { ClientContractDescriptor } from "../../src/contracts/clients.ts";
import { copyFixture, harness } from "../mcp-helpers.ts";

const OLD_HELLO = {
  protocolVersion: "2024-11-05",
  clientInfo: { name: "older-agent", version: "0.9" },
  capabilities: {
    experimental: {
      mizzen: {
        contractVersion: 1,
        capabilities: {
          tools: true,
          resources: true,
          notifications: false,
          progress: false,
          longRunningTasks: false,
          approvals: false,
          editing: false,
          cursors: false,
          streaming: false,
          crossRepository: false,
        },
      },
    },
  },
};

test("streaming and multi-repository absence has a named fallback, not a vague failure", { timeout: 180_000 }, async () => {
  const profile = detectClient(OLD_HELLO);
  assert.equal(profile.capabilities.streaming, false);
  assert.equal(profile.capabilities.crossRepository, false);
  assert.deepEqual(
    profile.fallbacks.filter((fallback) => fallback.capability === "streaming" || fallback.capability === "cross-repository").map((fallback) => fallback.fallback),
    [
      "Answers are returned whole when the call finishes; read a long operation through get_operation and its receipt hash.",
      "The served site is the only repository in one call; prepare one task per repository and name each site explicitly.",
    ],
  );

  const server = await harness(copyFixture("docs-site"));
  try {
    const init = (await server.rpc("initialize", OLD_HELLO as unknown as Record<string, unknown>)).result;
    const descriptor = init.capabilities.experimental.mizzen.descriptor as ClientContractDescriptor;
    const paths = descriptor.fallbacks.filter((path) => path.capability === "streaming" || path.capability === "crossRepository");
    assert.deepEqual(paths.map((path) => path.capability), ["streaming", "crossRepository"]);
    assert.match(paths[0]!.fallback, /get_operation/);
    assert.match(paths[1]!.fallback, /one task per repository/);

    // Neither capability gates a tool: the older client still reads and proposes through supported paths.
    assert.deepEqual(checkClientRequirements(descriptor, profile.capabilities), []);
    const page = await server.call("get_page", { page: "/install/" });
    assert.equal(page.isError, false);
    assert.equal(page.data.source, "install.md");
  } finally {
    await server.close();
  }
});
