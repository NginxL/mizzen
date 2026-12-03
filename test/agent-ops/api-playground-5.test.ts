// acc-029-api-playground-5: a validated request becomes deterministic curl, JavaScript, and Python samples with placeholder credentials.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildPlaygroundManifest,
  buildPlaygroundRequest,
  renderPlaygroundCodeSamples,
} from "../../src/api-reference/playground.ts";
import { readApiReference } from "../../src/api-reference/read.ts";
import type { PlaygroundManifest } from "../../src/contracts/render.ts";

const fixture = readFileSync(new URL("../../fixtures/api-playground/openapi.yaml", import.meta.url), "utf8");
const read = readApiReference(fixture, "fixtures/api-playground/openapi.yaml");
const getPet = buildPlaygroundManifest(read.document!.operations.find((operation) => operation.id === "getPet")!);

function request(manifest: PlaygroundManifest = getPet) {
  return buildPlaygroundRequest(manifest, {
    server: "https://api.example.com/v1",
    fields: { "path:petId": "rex", "query:fields": "full", "header:X-Trace": "trace-1" },
    credentials: { bearerAuth: "runtime-secret-token" },
  }).request!;
}

function sampleFile(language: string): string {
  return readFileSync(new URL(`../fixtures/api-playground/code-samples/get-pet.${language}.txt`, import.meta.url), "utf8");
}

test("the three configured samples match their fixtures and never carry the secret", () => {
  const samples = renderPlaygroundCodeSamples(request(), ["curl", "javascript", "python"]);
  assert.deepEqual(samples.map((sample) => sample.language), ["curl", "javascript", "python"]);
  assert.equal(samples[0]!.code, sampleFile("curl").trimEnd());
  assert.equal(samples[1]!.code, sampleFile("javascript").trimEnd());
  assert.equal(samples[2]!.code, sampleFile("python").trimEnd());
  for (const sample of samples) {
    assert.doesNotMatch(sample.code, /runtime-secret-token/);
    assert.match(sample.code, /<BEARER_TOKEN>/);
  }
});

test("samples are deterministic and languages are configured by the caller", () => {
  assert.deepEqual(renderPlaygroundCodeSamples(request(), ["curl", "python"]), renderPlaygroundCodeSamples(request(), ["curl", "python"]));
  assert.deepEqual(renderPlaygroundCodeSamples(request(), ["python"]).map((sample) => sample.language), ["python"]);
  assert.deepEqual(renderPlaygroundCodeSamples(request(), []), []);
});

test("a body and a query API key become placeholders too, never a submitted value", () => {
  const create = buildPlaygroundManifest(read.document!.operations.find((operation) => operation.id === "createPet")!);
  const post = buildPlaygroundRequest(create, {
    server: "https://api.example.com/v1",
    body: '{"name":"Rex"}',
    credentials: { bearerAuth: "post-secret" },
  }).request!;
  const curl = renderPlaygroundCodeSamples(post, ["curl"])[0]!.code;
  assert.match(curl, /--request POST/);
  assert.match(curl, /--data '\{"name":"Rex"\}'/);
  assert.doesNotMatch(curl, /post-secret/);

  const queryKey = renderPlaygroundCodeSamples(
    buildPlaygroundRequest(
      { ...create, security: [{ scheme: "queryKey", kind: "apiKey", in: "query", field: "api_key", scopes: [] }] },
      { server: "https://api.example.com/v1", body: '{"name":"Rex"}', credentials: { queryKey: "query-secret" } },
    ).request!,
    ["curl"],
  )[0]!.code;
  assert.match(queryKey, /api_key=<API_KEY>/);
  assert.doesNotMatch(queryKey, /query-secret/);
});
