// acc-029-client-compatibility-6: two harnesses with different capabilities run through one client-neutral boundary and keep separate observed results.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runHarnesses, type ClientHarness } from "../../src/clients/harness.ts";
import { detectClient } from "../../src/clients/detect.ts";
import { checkClientRequirements } from "../../src/clients/descriptor.ts";
import { contractDescriptor } from "../../src/mcp/descriptor.ts";
import { registryOf } from "../../src/mcp/registry.ts";
import { main } from "../../src/cli/index.ts";

function capture() {
  const writes: string[] = [];
  const errors: string[] = [];
  return {
    writes,
    errors,
    io: { write: (text: string) => void writes.push(text), error: (message: string) => void errors.push(message), log: () => undefined },
  };
}

test("an MCP harness and a CLI harness keep separate results through the adapter boundary", { timeout: 180_000 }, async () => {
  const mcp: ClientHarness = {
    id: "mcp-limited",
    capabilities: ["tools", "editing"],
    async run() {
      const registry = registryOf([{
        name: "apply_edit",
        description: "Apply one span.",
        inputSchema: { type: "object" },
        handler: async () => ({ text: "ok" }),
      }]);
      const profile = detectClient({
        clientInfo: { name: "limited" },
        capabilities: { experimental: { mizzen: { contractVersion: 1, capabilities: { editing: false } } } },
      });
      const problems = checkClientRequirements(contractDescriptor(registry.tools, ["2025-06-18"]), profile.capabilities);
      assert.deepEqual(problems.map((problem) => problem.path), ["/tools/apply_edit"]);
      return { detail: "descriptor refused apply_edit before the call" };
    },
  };

  const cli: ClientHarness = {
    id: "cli-only",
    capabilities: ["tools"],
    async run() {
      const c = capture();
      assert.equal(await main(["agent", "capabilities"], c.io), 0, c.errors.join("\n"));
      const document = JSON.parse(c.writes[0]!);
      assert.ok(document.capabilities.some((entry: { name: string; available: boolean }) => entry.name === "task" && entry.available));
      return { detail: "read tasks without MCP" };
    },
  };

  const observations = await runHarnesses([mcp, cli]);
  assert.deepEqual(observations.map((entry) => entry.id), ["cli-only", "mcp-limited"]);
  assert.deepEqual(observations.map((entry) => entry.capabilities), [["tools"], ["tools", "editing"]]);
  assert.deepEqual(observations.map((entry) => entry.outcome), ["pass", "pass"]);
  assert.match(observations[0]!.detail, /without MCP/);
  assert.match(observations[1]!.detail, /descriptor refused/);

  const mixed = await runHarnesses([
    cli,
    { id: "failing", capabilities: ["tools"], async run() { throw new Error("boom"); } },
    { id: "waiting", capabilities: ["tools"], async run() { return { skipped: true, detail: "waits on #1780" }; } },
  ]);
  assert.deepEqual(mixed.map((entry) => `${entry.id}:${entry.outcome}`), ["cli-only:pass", "failing:fail", "waiting:skipped"]);
  assert.equal(mixed[1]!.detail, "boom");
  assert.equal(mixed[2]!.detail, "waits on #1780");
});
