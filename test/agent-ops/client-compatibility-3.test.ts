// acc-029-client-compatibility-3: a client without MCP reads a task, its receipt, and a gateway session through the installed CLI as the same JSON.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.ts";

type Doc = Record<string, any>;

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "client-compat-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const contract = {
  version: 1,
  idempotencyKey: "client-compatibility-3",
  goal: "Update the install guide for Node 24",
  scope: { pages: ["/guide/install/"], blocks: [], collections: [], symbols: [], files: ["guide/install.md"] },
  snapshot: { content: "a".repeat(64), data: "b".repeat(64), config: "c".repeat(64), tooling: "d".repeat(64) },
  budget: { contextTokens: 6000, toolCalls: 20, timeMs: 60000 },
  permissions: { read: ["*"], write: ["agent"], check: ["agent"] },
  acceptance: [{ id: "doctor", statement: "The doctor passes", check: "doctor" }],
};

function capture(stdin = "") {
  const writes: string[] = [];
  const errors: string[] = [];
  return {
    writes,
    errors,
    io: {
      write: (text: string) => void writes.push(text),
      error: (message: string) => void errors.push(message),
      log: () => undefined,
      readStdin: async () => stdin,
    },
  };
}

function document(writes: readonly string[]): Doc {
  assert.equal(writes.length, 1, `one stdout document: ${writes.join("\n").slice(0, 200)}`);
  return JSON.parse(writes[0]!) as Doc;
}

const session = {
  contractVersion: 1,
  agent: { id: "agent-a", name: "Agent A" },
  client: { id: "cli", name: "CLI" },
  project: { id: "docs", root: "/site" },
  snapshot: { hash: "a".repeat(64), asOf: "2026-01-15T09:30:00.000Z" },
  capabilities: ["read", "propose"],
  policyLock: { version: 1, hash: "b".repeat(64) },
};

test("a client without MCP reads a task and its receipt through the CLI", { timeout: 180_000 }, async () => {
  const root = tree({
    "mizzen.yml": "title: Agent demo\n",
    "index.md": "# Home\n",
    "guide/install.md": "# Install\n\nInstall the engine with Node 24.\n",
  });

  const register = capture(JSON.stringify(contract));
  assert.equal(await main(["agent", "task", "register", root, "--stdin"], register.io), 0, register.errors.join("\n"));
  const task = document(register.writes);

  const run = capture();
  assert.equal(await main(["agent", "task", "run", task.taskId, root], run.io), 0, run.errors.join("\n"));

  const read = capture();
  assert.equal(await main(["agent", "task", "receipt", task.taskId, root], read.io), 0, read.errors.join("\n"));
  const receipt = document(read.writes);
  assert.equal(receipt.command, "agent.task.receipt");
  assert.equal(receipt.receipt.taskId, task.taskId);
  assert.equal(receipt.receipt.outcome, "prepared");
  assert.equal(receipt.receipt.taskState, "verify");
  assert.equal(receipt.receipt.result.task.id, task.taskId);

  const missing = capture();
  assert.equal(await main(["agent", "task", "receipt", "0".repeat(64), root], missing.io), 1);
  assert.equal(document(missing.writes).problems[0].code, "agent.receipt-missing");
});

test("a gateway session validates through the CLI and a bad one names its JSON Pointer", { timeout: 180_000 }, async () => {
  const root = tree({ "session.json": JSON.stringify(session) });
  const read = capture();
  assert.equal(await main(["agent", "session", join(root, "session.json")], read.io), 0, read.errors.join("\n"));
  const document = JSON.parse(read.writes[0]!) as Doc;
  assert.equal(document.command, "agent.session");
  assert.deepEqual(document.session, session);

  writeFileSync(join(root, "bad.json"), JSON.stringify({ ...session, contractVersion: 9 }));
  const bad = capture();
  assert.equal(await main(["agent", "session", join(root, "bad.json")], bad.io), 2);
  const refused = JSON.parse(bad.writes[0]!) as Doc;
  assert.equal(refused.ok, false);
  assert.equal(refused.problems[0].path, "/contractVersion");
  assert.equal(refused.problems[0].code, "gateway.version-newer");
});
