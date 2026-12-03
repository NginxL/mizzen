// acc-029-api-playground-8: a runtime result is joined to its declared status and media type, with size caps and a safe binary download.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildPlaygroundManifest,
  buildPlaygroundRequest,
  evaluatePlaygroundExecution,
} from "../../src/api-reference/playground.ts";
import { readApiReference } from "../../src/api-reference/read.ts";
import type { PlaygroundManifest } from "../../src/contracts/render.ts";

const fixture = readFileSync(new URL("../../fixtures/api-playground/openapi.yaml", import.meta.url), "utf8");
const read = readApiReference(fixture, "fixtures/api-playground/openapi.yaml");
const getPet = buildPlaygroundManifest(read.document!.operations.find((operation) => operation.id === "getPet")!);
const request = buildPlaygroundRequest(getPet, { server: "https://api.example.com/v1", fields: { "path:petId": "rex" } }).request!;

/** The manifest with its `200` response replaced by one media type. */
function withResponse(status: string, type: string): PlaygroundManifest {
  return { ...getPet, responses: [{ status, description: "A response.", content: [{ type }] }] };
}

test("a valid response joins its status, declared range, media type, sorted headers, and parsed body", () => {
  const outcome = evaluatePlaygroundExecution(getPet, {
    request,
    response: {
      status: 200,
      headers: { "X-Total": "1", "content-type": "application/json; charset=utf-8" },
      body: '{"id":"rex","name":"Rex"}',
      durationMs: 9,
    },
    durationMs: 9,
  });
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.response, {
    status: 200,
    declaredStatus: "200",
    mediaType: "application/json",
    headers: [
      ["X-Total", "1"],
      ["content-type", "application/json; charset=utf-8"],
    ],
    durationMs: 9,
    body: { kind: "json", value: { id: "rex", name: "Rex" } },
  });
});

test("a status range and a default response both match when no exact code is declared", () => {
  const range = evaluatePlaygroundExecution(withResponse("2XX", "application/json"), {
    request,
    response: { status: 201, headers: { "content-type": "application/json" }, body: "{}" },
    durationMs: 1,
  });
  assert.equal(range.ok, true);
  assert.equal(range.response?.declaredStatus, "2XX");

  const fallback = evaluatePlaygroundExecution(withResponse("default", "application/json"), {
    request,
    response: { status: 503, headers: { "content-type": "application/json" }, body: "{}" },
    durationMs: 1,
  });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.response?.declaredStatus, "default");
});

test("a valid JSON response, an unsupported type, and an oversized text response stay distinct", () => {
  const valid = evaluatePlaygroundExecution(getPet, {
    request,
    response: { status: 200, headers: { "content-type": "application/json" }, body: '{"id":"rex","name":"Rex"}' },
    durationMs: 1,
  });
  assert.equal(valid.ok, true);

  const unsupported = evaluatePlaygroundExecution(getPet, {
    request,
    response: { status: 200, headers: { "content-type": "text/csv" }, body: "id,name" },
    durationMs: 1,
  });
  assert.equal(unsupported.failure?.kind, "media-type");

  const oversized = evaluatePlaygroundExecution(
    getPet,
    { request, response: { status: 200, headers: { "content-type": "application/json" }, body: '{"id":"rex","name":"Rex"}' }, durationMs: 1 },
    { textBytes: 5 },
  );
  assert.equal(oversized.ok, false);
  assert.equal(oversized.failure?.kind, "size");
  assert.equal(oversized.failure?.code, "playground.error.size");
  assert.equal(oversized.response, undefined);
});

test("a binary response becomes a digest and size, and an oversized binary is refused", () => {
  const bytes = Uint8Array.from([1, 2, 3]);
  const image = evaluatePlaygroundExecution(withResponse("200", "image/png"), {
    request,
    response: { status: 200, headers: { "content-type": "image/png" }, body: bytes },
    durationMs: 2,
  });
  assert.equal(image.ok, true);
  assert.deepEqual(image.response?.body, {
    kind: "binary",
    download: {
      filename: "getPet.png",
      mediaType: "image/png",
      size: 3,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  });
  assert.doesNotMatch(JSON.stringify(image), /\[1,2,3\]/);

  const oversized = evaluatePlaygroundExecution(
    withResponse("200", "application/octet-stream"),
    { request, response: { status: 200, headers: { "content-type": "application/octet-stream" }, body: bytes }, durationMs: 2 },
    { binaryBytes: 2 },
  );
  assert.equal(oversized.failure?.kind, "size");
  assert.match(oversized.failure?.message ?? "", /binary limit/);
});

test("a text response is shown as text, and an empty binary response as empty", () => {
  const text = evaluatePlaygroundExecution(withResponse("200", "text/plain"), {
    request,
    response: { status: 200, headers: { "content-type": "text/plain" }, body: "hello" },
    durationMs: 1,
  });
  assert.deepEqual(text.response?.body, { kind: "text", value: "hello" });

  const empty = evaluatePlaygroundExecution(withResponse("200", "image/png"), {
    request,
    response: { status: 200, headers: { "content-type": "image/png" }, body: new Uint8Array() },
    durationMs: 1,
  });
  assert.deepEqual(empty.response?.body, { kind: "empty" });
});
