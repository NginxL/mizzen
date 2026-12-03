// acc-029-api-playground-2: declared path, query, header, and body values are checked before any request is built.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildPlaygroundManifest, buildPlaygroundRequest } from "../../src/api-reference/playground.ts";
import { readApiReference } from "../../src/api-reference/read.ts";

const fixture = readFileSync(new URL("../../fixtures/api-playground/openapi.yaml", import.meta.url), "utf8");
const read = readApiReference(fixture, "fixtures/api-playground/openapi.yaml");
const document = read.document!;
const getPet = buildPlaygroundManifest(document.operations.find((operation) => operation.id === "getPet")!);
const createPet = buildPlaygroundManifest(document.operations.find((operation) => operation.id === "createPet")!);

test("a valid request fills the path, sorts the query, and carries the declared headers", () => {
  const result = buildPlaygroundRequest(getPet, {
    server: "https://api.example.com/v1/",
    fields: { "path:petId": "rex", "query:limit": "5", "query:fields": "full", "header:X-Trace": "trace-1" },
  });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.request, {
    method: "get",
    url: "https://api.example.com/v1/pets/rex?fields=full&limit=5",
    headers: { "X-Trace": "trace-1" },
  });
  assert.deepEqual(buildPlaygroundRequest(getPet, {
    server: "https://api.example.com/v1/",
    fields: { "path:petId": "rex", "query:limit": "5", "query:fields": "full", "header:X-Trace": "trace-1" },
  }), result);
});

test("a required parameter, a value outside an enum, an out-of-range number, and a bad pattern each fail at their field", () => {
  const result = buildPlaygroundRequest(getPet, {
    server: "https://api.example.com/v1",
    fields: { "path:petId": "Rex 1", "query:fields": "nope", "query:limit": "0" },
  });
  assert.equal(result.request, undefined);
  assert.deepEqual(
    result.problems.map((item) => [item.code, item.field]),
    [
      ["playground.pattern", "path:petId"],
      ["playground.enum", "query:fields"],
      ["playground.minimum", "query:limit"],
    ],
  );
  assert.match(result.problems[0]!.message, /Pet Id/);
});

test("a missing required field and an undeclared field are refused before submission", () => {
  const missing = buildPlaygroundRequest(getPet, { server: "https://api.example.com/v1", fields: {} });
  assert.deepEqual(missing.problems.map((item) => [item.code, item.field]), [["playground.required", "path:petId"]]);

  const unknown = buildPlaygroundRequest(getPet, {
    server: "https://api.example.com/v1",
    fields: { "path:petId": "rex", "header:Nope": "x" },
  });
  assert.deepEqual(unknown.problems.map((item) => [item.code, item.field]), [["playground.unknown-field", "header:Nope"]]);
});

test("the body is parsed and checked against the declared schema", () => {
  const valid = buildPlaygroundRequest(createPet, { server: "https://api.example.com/v1", body: '{"name":"Rex"}' });
  assert.deepEqual(valid.problems, []);
  assert.equal(valid.request?.contentType, "application/json");
  assert.equal(valid.request?.headers["Content-Type"], "application/json");
  assert.equal(valid.request?.body, '{"name":"Rex"}');

  const missing = buildPlaygroundRequest(createPet, { server: "https://api.example.com/v1" });
  assert.deepEqual(missing.problems.map((item) => [item.code, item.field]), [["playground.required", "body"]]);

  const missingProperty = buildPlaygroundRequest(createPet, { server: "https://api.example.com/v1", body: '{"tag":"dog"}' });
  assert.deepEqual(missingProperty.problems.map((item) => [item.code, item.field]), [["playground.required", "body.name"]]);

  const tooShort = buildPlaygroundRequest(createPet, { server: "https://api.example.com/v1", body: '{"name":""}' });
  assert.deepEqual(tooShort.problems.map((item) => [item.code, item.field]), [["playground.min-length", "body.name"]]);

  const wrongType = buildPlaygroundRequest(createPet, { server: "https://api.example.com/v1", body: '{"name":3}' });
  assert.deepEqual(wrongType.problems.map((item) => [item.code, item.field]), [["playground.type", "body.name"]]);

  const badJson = buildPlaygroundRequest(createPet, { server: "https://api.example.com/v1", body: "{" });
  assert.deepEqual(badJson.problems.map((item) => [item.code, item.field]), [["playground.body-json", "body"]]);

  const badType = buildPlaygroundRequest(createPet, {
    server: "https://api.example.com/v1",
    body: '{"name":"Rex"}',
    contentType: "text/plain",
  });
  assert.deepEqual(badType.problems.map((item) => [item.code, item.field]), [["playground.content-type", "body"]]);
});
