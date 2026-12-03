// acc-029-ask-docs-1: the provider contract names model, endpoint, credential reference, and capabilities
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createAskProvider, parseAskProvider } from "../../src/knowledge/ask.ts";

const fixture = JSON.parse(
  readFileSync(fileURLToPath(new URL("../fixtures/ask-docs/provider.json", import.meta.url)), "utf8"),
) as Record<string, unknown>;

function copy(): Record<string, any> {
  return JSON.parse(JSON.stringify(fixture)) as Record<string, any>;
}

function codes(value: unknown): readonly string[] {
  return parseAskProvider(value).problems.map((problem) => problem.code);
}

test("the provider fixture parses to its versioned public form", () => {
  const parsed = parseAskProvider(fixture);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.provider, fixture);
  assert.deepEqual(parseAskProvider(fixture).provider, parsed.provider);
});

test("a credential is a reference, never a stored value", () => {
  const value = copy();
  value.credential = { kind: "env", name: "ASK_PROVIDER_KEY" };
  assert.deepEqual(parseAskProvider(value).problems, []);

  value.credential = { kind: "env", name: "ASK_PROVIDER_KEY", value: "sk-live-1234567890" };
  assert.deepEqual(codes(value), ["ask.provider-credential"]);
});

test("an inline api key is refused as an unknown provider field", () => {
  const value = copy();
  value.apiKey = "sk-live-1234567890";
  const problems = parseAskProvider(value).problems;
  assert.deepEqual(problems.map(({ path, code }) => ({ path, code })), [
    { path: "/apiKey", code: "ask.provider-unknown-key" },
  ]);
  assert.match(problems[0]!.message, /credential/);
});

test("a provider contract of another version is refused instead of guessed", () => {
  const value = copy();
  value.contractVersion = 2;
  assert.deepEqual(codes(value), ["ask.provider-version"]);
});

test("a missing endpoint or model version is refused at its field", () => {
  const value = copy();
  delete value.endpoint;
  value.model.version = "";
  assert.deepEqual(parseAskProvider(value).problems.map(({ path, code }) => ({ path, code })), [
    { path: "/endpoint", code: "ask.provider-endpoint" },
    { path: "/model/version", code: "ask.provider-model" },
  ]);
});

test("a fake provider is configurable without model code or a credential in the engine", async () => {
  const created = createAskProvider(fixture, {
    ask: async (request) => ({
      status: "answered",
      text: `fixture answer for ${request.query}`,
      citations: [],
    }),
  });
  assert.deepEqual(created.problems, []);
  assert.equal(created.provider?.definition.model.name, "fixture-model");
  const answer = await created.provider!.ask({
    contractVersion: 1,
    model: created.provider!.definition.model,
    query: "install",
    locale: "en",
    version: "v1",
    snapshot: "abc",
    context: [],
    history: [],
  });
  assert.equal(answer.text, "fixture answer for install");
});
