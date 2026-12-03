// acc-029-client-compatibility-2: initialize, discovery, read, edit proposal, error, and disconnect run against the server, and every scenario records pass, failure, or skipped execution.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { copyFixture, THEME } from "../mcp-helpers.ts";

const BIN = fileURLToPath(new URL("../../bin/mizzen.ts", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/client-compatibility/conformance.json", import.meta.url));

interface Scenario {
  readonly id: string;
  readonly summary: string;
  readonly gateway?: boolean;
  readonly skipReason?: string;
}

const scenarios = (JSON.parse(readFileSync(FIXTURE, "utf8")) as { scenarios: readonly Scenario[] }).scenarios;
const clients: Client[] = [];

async function connect(root: string, extra: string[] = []): Promise<Client> {
  const transport = new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp", root, "--theme", THEME, ...extra], stderr: "ignore" });
  const client = new Client({ name: "conformance", version: "1" });
  await client.connect(transport);
  clients.push(client);
  return client;
}

after(async () => {
  await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
});

const text = (result: unknown): string => ((result as { content: { text: string }[] }).content[0]?.text ?? "");
const data = (result: unknown): any => JSON.parse(text(result));

async function run(id: string): Promise<void> {
  if (id === "initialize" || id === "discovery" || id === "error") {
    const client = await connect(copyFixture("docs-site"));
    if (id === "initialize") {
      assert.ok((await client.getServerCapabilities()) !== undefined);
      assert.equal(client.getServerVersion()?.name, "mizzen");
    } else if (id === "discovery") {
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      assert.ok(names.includes("search_docs") && names.includes("get_page"));
    } else {
      const refused = await client.callTool({ name: "not_a_tool", arguments: {} });
      assert.equal(refused.isError, true);
      assert.match(text(refused), /Unknown tool/);
    }
    return;
  }
  if (id === "read" || id === "edit-proposal") {
    const root = copyFixture("docs-site");
    const client = await connect(root, ["--allow-edits"]);
    if (id === "read") {
      const page = data(await client.callTool({ name: "get_page", arguments: { page: "/install/" } }));
      assert.equal(page.source, "install.md");
      assert.match(page.markdown, /Beacon/);
    } else {
      const block = data(await client.callTool({ name: "get_block_source", arguments: { page: "/install/", text: "Beacon ships as a single binary" } }));
      const proposed = data(await client.callTool({
        name: "propose_edit",
        arguments: { file: block.file, span: block.span, expected: block.text, beforeHash: block.beforeHash, replacement: "Beacon is one binary." },
      }));
      assert.equal(proposed.applied, false);
      assert.match(readFileSync(join(root, "install.md"), "utf8"), /Beacon ships as a single binary/);
    }
    return;
  }
  if (id === "disconnect") {
    const client = await connect(copyFixture("docs-site"));
    await client.ping();
    await client.close();
    return;
  }
  throw new Error(`no runner for scenario ${id}`);
}

test("every conformance scenario records a result and skipped execution is not a pass", { timeout: 600_000 }, async () => {
  const results: { id: string; outcome: "pass" | "fail" | "skipped"; detail?: string }[] = [];
  for (const scenario of scenarios) {
    if (scenario.gateway === true) {
      results.push({ id: scenario.id, outcome: "skipped", detail: scenario.skipReason ?? "gateway is not installed" });
      continue;
    }
    try {
      await run(scenario.id);
      results.push({ id: scenario.id, outcome: "pass" });
    } catch (error) {
      results.push({ id: scenario.id, outcome: "fail", detail: error instanceof Error ? error.message : String(error) });
    }
  }

  assert.equal(results.length, scenarios.length);
  for (const result of results) assert.ok(result.outcome === "pass" || result.outcome === "skipped", `${result.id} ${result.outcome}: ${result.detail ?? ""}`);
  assert.deepEqual(results.map((result) => result.id), scenarios.map((scenario) => scenario.id));
  const skipped = results.filter((result) => result.outcome === "skipped");
  assert.deepEqual(skipped.map((result) => result.id), ["gateway-session"]);
  assert.match(skipped[0]!.detail ?? "", /#1780/);
  assert.equal(results.filter((result) => result.outcome === "pass").length, 6);
});
