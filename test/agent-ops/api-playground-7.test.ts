// acc-029-api-playground-7: CORS, network, status, media-type, and schema failures stay distinguishable, and an invalid response is never a valid result.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildPlaygroundManifest,
  buildPlaygroundRequest,
  classifyPlaygroundError,
  evaluatePlaygroundExecution,
  executePlaygroundRequest,
} from "../../src/api-reference/playground.ts";
import { readApiReference } from "../../src/api-reference/read.ts";
import type { PlaygroundTransportResponse } from "../../src/contracts/render.ts";

const fixture = readFileSync(new URL("../../fixtures/api-playground/openapi.yaml", import.meta.url), "utf8");
const read = readApiReference(fixture, "fixtures/api-playground/openapi.yaml");
const getPet = buildPlaygroundManifest(read.document!.operations.find((operation) => operation.id === "getPet")!);
const request = buildPlaygroundRequest(getPet, { server: "https://api.example.com/v1", fields: { "path:petId": "rex" } }).request!;

function response(overrides: Partial<PlaygroundTransportResponse> = {}): PlaygroundTransportResponse {
  return {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body: '{"id":"rex","name":"Rex"}',
    durationMs: 5,
    ...overrides,
  };
}

test("CORS, network, timeout, and unknown errors classify with stable codes", () => {
  assert.deepEqual(classifyPlaygroundError(new TypeError("CORS: blocked by Access-Control-Allow-Origin")), {
    kind: "cors",
    code: "playground.error.cors",
    message: "The server did not allow this origin (CORS).",
    retryable: false,
  });
  assert.equal(classifyPlaygroundError(new TypeError("Failed to fetch")).code, "playground.error.network");
  assert.equal(classifyPlaygroundError(new TypeError("Failed to fetch")).retryable, true);
  assert.equal(classifyPlaygroundError(Object.assign(new Error("gone"), { name: "AbortError" })).code, "playground.error.timeout");
  assert.equal(classifyPlaygroundError(new Error("something odd")).code, "playground.error.unknown");
});

test("a valid response is the only outcome reported as ok", async () => {
  const execution = await executePlaygroundRequest(request, () => response());
  const outcome = evaluatePlaygroundExecution(getPet, execution);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.failure, undefined);
  assert.deepEqual(outcome.response?.body, { kind: "json", value: { id: "rex", name: "Rex" } });
  assert.equal(outcome.response?.declaredStatus, "200");
});

test("an undeclared status, an unsupported type, and a missing body each fail without a schema success", () => {
  const status = evaluatePlaygroundExecution(getPet, { request, response: response({ status: 418 }), durationMs: 5 });
  assert.equal(status.ok, false);
  assert.equal(status.failure?.kind, "status");
  assert.equal(status.failure?.code, "playground.error.status");

  const type = evaluatePlaygroundExecution(getPet, {
    request,
    response: response({ headers: { "content-type": "text/plain" }, body: "ok" }),
    durationMs: 5,
  });
  assert.equal(type.ok, false);
  assert.equal(type.failure?.kind, "media-type");
  assert.match(type.failure?.message ?? "", /text\/plain/);

  const missingType = evaluatePlaygroundExecution(getPet, { request, response: response({ headers: {} }), durationMs: 5 });
  assert.equal(missingType.ok, false);
  assert.equal(missingType.failure?.kind, "media-type");
});

test("an invalid schema or invalid JSON is a failure with the field that failed", () => {
  const missingName = evaluatePlaygroundExecution(getPet, {
    request,
    response: response({ body: '{"id":"rex"}' }),
    durationMs: 5,
  });
  assert.equal(missingName.ok, false);
  assert.equal(missingName.failure?.kind, "schema");
  assert.deepEqual(missingName.problems.map((item) => [item.code, item.field]), [["playground.required", "response.name"]]);
  assert.match(missingName.failure?.message ?? "", /required/);

  const wrongType = evaluatePlaygroundExecution(getPet, {
    request,
    response: response({ body: '{"id":1,"name":"Rex"}' }),
    durationMs: 5,
  });
  assert.equal(wrongType.ok, false);
  assert.deepEqual(wrongType.problems.map((item) => item.field), ["response.id"]);

  const invalidJson = evaluatePlaygroundExecution(getPet, { request, response: response({ body: "{" }), durationMs: 5 });
  assert.equal(invalidJson.ok, false);
  assert.equal(invalidJson.failure?.kind, "schema");
  assert.match(invalidJson.failure?.message ?? "", /not valid JSON/);
});

test("a declared error response with its own schema is valid, and no body is required where none is declared", () => {
  const notFound = evaluatePlaygroundExecution(getPet, {
    request,
    response: response({
      status: 404,
      headers: { "content-type": "application/problem+json" },
      body: '{"code":"not-found","message":"No pet."}',
    }),
    durationMs: 5,
  });
  assert.equal(notFound.ok, true);
  assert.deepEqual(notFound.response?.body, { kind: "json", value: { code: "not-found", message: "No pet." } });

  const noContentManifest = { ...getPet, responses: [{ status: "204", description: "Removed.", content: [] }] };
  const noContent = evaluatePlaygroundExecution(noContentManifest, { request, response: { status: 204, durationMs: 2 }, durationMs: 2 });
  assert.equal(noContent.ok, true);
  assert.deepEqual(noContent.response?.body, { kind: "empty" });
  assert.equal(
    evaluatePlaygroundExecution(noContentManifest, {
      request,
      response: { status: 204, body: "oops", headers: { "content-type": "text/plain" }, durationMs: 2 },
      durationMs: 2,
    }).failure?.kind,
    "media-type",
  );
});

test("a thrown adapter failure reaches the outcome as a classified failure, never ok", async () => {
  const execution = await executePlaygroundRequest(request, () => {
    throw new TypeError("Failed to fetch");
  });
  const outcome = evaluatePlaygroundExecution(getPet, execution);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.failure?.code, "playground.error.network");
  assert.equal(outcome.failure?.retryable, true);
});
