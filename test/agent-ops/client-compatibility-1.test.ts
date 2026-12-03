// acc-029-client-compatibility-1: a client reads the installed descriptor at initialize and checks capability requirements before any tool runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkClientRequirements } from "../../src/clients/descriptor.ts";
import { detectClient } from "../../src/clients/detect.ts";
import { CLIENT_CONTRACT_VERSION } from "../../src/clients/version.ts";
import type { ClientContractDescriptor } from "../../src/contracts/clients.ts";
import { copyFixture, harness } from "../mcp-helpers.ts";

const HELLO = fileURLToPath(new URL("../fixtures/client-compatibility/hello-editing-off.json", import.meta.url));
const ALL_CAPABILITIES = ["tools", "resources", "notifications", "progress", "longRunningTasks", "approvals", "editing", "cursors", "streaming", "crossRepository"];

test("initialize publishes the installed contract before any tool runs, and the same server gives the same bytes", { timeout: 180_000 }, async () => {
  const first = await harness(copyFixture("docs-site"), { allowEdits: true });
  const second = await harness(copyFixture("docs-site"), { allowEdits: true });
  try {
    const hello = { protocolVersion: "2025-06-18", clientInfo: { name: "claude-code", version: "1" } };
    const init = (await first.rpc("initialize", hello)).result;
    const descriptor = init.capabilities.experimental.mizzen.descriptor as ClientContractDescriptor;

    assert.equal(descriptor.contractVersion, CLIENT_CONTRACT_VERSION);
    assert.deepEqual(descriptor.transports, ["stdio"]);
    assert.deepEqual(descriptor.protocolVersions, ["2025-06-18", "2025-03-26", "2024-11-05"]);
    assert.deepEqual(descriptor.receipts.map((receipt) => receipt.name), ["text", "json"]);
    assert.deepEqual(descriptor.fallbacks.map((path) => path.capability), ALL_CAPABILITIES);

    // The tool list, its requirements, and its public input cannot drift from tools/list.
    const listed = (await first.rpc("tools/list")).result.tools as readonly { name: string; inputSchema: unknown }[];
    assert.deepEqual(descriptor.tools.map((tool) => tool.name), listed.map((tool) => tool.name));
    for (const tool of descriptor.tools) {
      assert.ok(tool.requires.includes("tools"), `${tool.name} needs tools`);
      assert.deepEqual(tool.inputSchema, listed.find((entry) => entry.name === tool.name)?.inputSchema, `${tool.name} input schema`);
    }
    assert.deepEqual(descriptor.tools.find((tool) => tool.name === "apply_edit")?.requires, ["tools", "editing"]);
    assert.deepEqual(descriptor.tools.find((tool) => tool.name === "propose_edit")?.requires, ["tools"]);

    const again = (await second.rpc("initialize", hello)).result;
    assert.deepEqual(again.capabilities.experimental.mizzen.descriptor, descriptor);
  } finally {
    await first.close();
    await second.close();
  }
});

test("a client checks the requirements of the first fixture before executing, and an unsupported tool leaves source unchanged", { timeout: 180_000 }, async () => {
  const hello = JSON.parse(readFileSync(HELLO, "utf8")) as Parameters<typeof detectClient>[0];
  const profile = detectClient(hello);
  assert.equal(profile.capabilities.editing, false);

  const server = await harness(copyFixture("docs-site"), { allowEdits: true });
  try {
    const init = (await server.rpc("initialize", hello as Record<string, unknown>)).result;
    assert.equal(init._meta.mizzen.capabilities.editing, false);
    const descriptor = init.capabilities.experimental.mizzen.descriptor as ClientContractDescriptor;

    const problems = checkClientRequirements(descriptor, profile.capabilities);
    assert.deepEqual(problems.map((problem) => problem.path), ["/tools/apply_edit"]);
    assert.equal(problems[0]?.code, "client.requirement-missing");
    assert.match(problems[0]!.message, /requires `editing`/);
    assert.match(problems[0]!.message, /propose_edit/);
    assert.ok(!problems.some((problem) => problem.path === "/tools/propose_edit"), "the fallback path fits this client");

    const before = readFileSync(join(server.root, "install.md"), "utf8");
    const refused = (await server.rpc("tools/call", { name: "apply_edit", arguments: {} })).result;
    assert.equal(refused.isError, true);
    assert.equal(refused.structuredContent.code, "client-editing-unavailable");
    assert.match(refused.content[0].text, /propose_edit/);
    assert.equal(readFileSync(join(server.root, "install.md"), "utf8"), before);
  } finally {
    await server.close();
  }
});
