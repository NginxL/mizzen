/** The gateway session contract: one stable fixture and a positioned, stable diagnostic for every rejection. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseGatewaySession } from "../../src/mcp/gateway/session.ts";

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL("../fixtures/agent-gateway/session.json", import.meta.url)), "utf8"),
) as Record<string, unknown>;

function copy(): Record<string, any> {
  return JSON.parse(JSON.stringify(fixture)) as Record<string, any>;
}

function problemsOf(value: unknown): readonly { path: string; code: string; message: string }[] {
  return parseGatewaySession(value).problems;
}

test("the gateway session fixture parses to its stable form", () => {
  const result = parseGatewaySession(fixture);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.session, fixture);
  assert.deepEqual(parseGatewaySession(fixture), result);
});

test("a value that is not an object is refused at the document", () => {
  assert.deepEqual(problemsOf([]), [
    { path: "", code: "gateway.not-object", message: "A gateway session must be a JSON object." },
  ]);
});

test("a missing required field is refused at its JSON Pointer", () => {
  const value = copy();
  delete value.agent;
  assert.deepEqual(problemsOf(value).map(({ path, code }) => ({ path, code })), [
    { path: "/agent", code: "gateway.agent-missing" },
  ]);
});

test("a newer contract version is refused instead of guessed", () => {
  const value = copy();
  value.contractVersion = 2;
  assert.deepEqual(problemsOf(value).map(({ path, code }) => ({ path, code })), [
    { path: "/contractVersion", code: "gateway.version-newer" },
  ]);
});

test("an instant the schema cannot read is refused at its field", () => {
  const value = copy();
  value.snapshot.asOf = "yesterday";
  assert.deepEqual(problemsOf(value).map(({ path, code }) => ({ path, code })), [
    { path: "/snapshot/asOf", code: "gateway.snapshot-invalid" },
  ]);
});

test("a policy lock version that is not a positive integer is refused", () => {
  const value = copy();
  value.policyLock.version = "3";
  assert.deepEqual(problemsOf(value).map(({ path, code }) => ({ path, code })), [
    { path: "/policyLock/version", code: "gateway.policy-lock-invalid" },
  ]);
});

test("a capability set has unique names", () => {
  const value = copy();
  value.capabilities = ["read", "search", "read"];
  assert.deepEqual(problemsOf(value).map(({ path, code }) => ({ path, code })), [
    { path: "/capabilities/2", code: "gateway.capability-duplicate" },
  ]);
});

test("an unknown top-level field is refused with the allowed set", () => {
  const value = copy();
  value.transport = "stdio";
  const problems = problemsOf(value);
  assert.deepEqual(problems.map(({ path, code }) => ({ path, code })), [{ path: "/transport", code: "gateway.unknown-key" }]);
  assert.match(problems[0]!.message, /capabilities/);
});
