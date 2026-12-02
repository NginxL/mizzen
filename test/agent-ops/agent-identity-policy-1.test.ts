import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentIdentity } from "../../src/contracts/permissions.ts";
import { auditLine } from "../../src/permissions/audit.ts";
import { auditOf, decideAccess } from "../../src/permissions/evaluate.ts";
import { parseAgentIdentity, startAgentSession } from "../../src/permissions/identity.ts";
import { defaultAccessPolicy } from "../../src/permissions/policy.ts";

const prompt = "Summarize the guide for the reviewer.";

function identity(value: Record<string, string>): AgentIdentity {
  const result = parseAgentIdentity(value);
  assert.equal(result.problems.length, 0, JSON.stringify(result.problems));
  assert.ok(result.identity !== undefined);
  return result.identity;
}

const agents = {
  writer: identity({ agent: "agent-writer", client: "cli/1.0", credential: "key-writer" }),
  reader: identity({ agent: "agent-reader", client: "mcp/0.9", credential: "key-reader" }),
};

test("two agents with one prompt get distinct sessions and audit attribution", () => {
  const writer = startAgentSession(agents.writer, prompt);
  const reader = startAgentSession(agents.reader, prompt);
  assert.equal(writer.prompt, prompt);
  assert.equal(reader.prompt, prompt);
  assert.notEqual(writer.id, reader.id);

  const policy = defaultAccessPolicy("task-a");
  const request = {
    capability: "read" as const,
    task: "task-a",
    snapshot: "snapshot-a",
    resource: { kind: "page" as const, id: "guide.md" },
  };
  const writerDecision = decideAccess(policy, { ...request, actor: writer.identity });
  const readerDecision = decideAccess(policy, { ...request, actor: reader.identity });
  assert.equal(writerDecision.allowed, true);
  assert.equal(readerDecision.allowed, true);

  const lines = [writer, reader].map((session) => {
    const line = auditLine(auditOf(policy, { ...request, actor: session.identity }, { ...writerDecision }));
    return JSON.parse(line) as Record<string, unknown>;
  });
  assert.equal(lines[0]?.actor, "agent-writer");
  assert.equal(lines[0]?.client, "cli/1.0");
  assert.equal(lines[1]?.actor, "agent-reader");
  assert.equal(lines[1]?.client, "mcp/0.9");
});
