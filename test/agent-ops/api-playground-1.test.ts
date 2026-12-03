// acc-029-api-playground-1: the existing operation model gains a versioned interactive manifest without changing its pages.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildApiReferencePages } from "../../src/api-reference/pages.ts";
import { buildPlaygroundManifest, playgroundLabel } from "../../src/api-reference/playground.ts";
import { readApiReference, type ApiOperation } from "../../src/api-reference/read.ts";
import { PLAYGROUND_CONTRACT_VERSION } from "../../src/contracts/version.ts";

const fixture = readFileSync(new URL("../../fixtures/api-playground/openapi.yaml", import.meta.url), "utf8");
const existing = readFileSync(new URL("../../fixtures/api-reference/openapi.yaml", import.meta.url), "utf8");

function operation(id: string): ApiOperation {
  const read = readApiReference(fixture, "fixtures/api-playground/openapi.yaml");
  assert.deepEqual(read.diagnostics, []);
  const found = read.document?.operations.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`No operation "${id}".`);
  return found;
}

test("the existing reference pages read and build unchanged", () => {
  const read = readApiReference(existing, "fixtures/api-reference/openapi.yaml");
  assert.deepEqual(read.diagnostics, []);
  const built = buildApiReferencePages(read.document!);
  assert.deepEqual(built.diagnostics, []);
  assert.equal(built.pages.length, 5);
  assert.equal(read.document!.operations[0]!.servers[0]!.url, "https://api.example.com/v1");
  assert.deepEqual(read.document!.operations[0]!.security, []);
});

test("the manifest carries the versioned operation, servers, parameters, body, responses, and security", () => {
  const manifest = buildPlaygroundManifest(operation("getPet"));
  assert.equal(manifest.version, PLAYGROUND_CONTRACT_VERSION);
  assert.deepEqual(manifest.operation, {
    id: "getPet",
    method: "get",
    path: "/pets/{petId}",
    url: "/reference/getPet/",
    title: "Get a pet",
    deprecated: false,
  });
  assert.deepEqual(
    manifest.servers.map((server) => [server.url, server.variables.map((variable) => variable.name)]),
    [
      ["https://{region}.api.example.com/v1", ["region"]],
      ["https://staging.api.example.com/v1", []],
    ],
  );
  assert.deepEqual(manifest.servers[0]!.variables[0], {
    name: "region",
    default: "eu",
    values: ["eu", "us"],
    description: "The region to call.",
  });
  assert.deepEqual(
    manifest.parameters.map((parameter) => [parameter.in, parameter.name, parameter.label, parameter.required]),
    [
      ["path", "petId", "Pet Id", true],
      ["query", "fields", "Fields", false],
      ["query", "limit", "Limit", false],
      ["header", "X-Trace", "X Trace", false],
    ],
  );
  assert.deepEqual(manifest.parameters[1]!.schema.enum, ["full", "summary"]);
  assert.equal(manifest.parameters[2]!.schema.maximum, 50);
  assert.deepEqual(manifest.responses.map((response) => response.status), ["200", "404"]);
  assert.equal(manifest.responses[0]!.content[0]!.schema?.required[0], "id");
  assert.deepEqual(manifest.security, [{ scheme: "bearerAuth", kind: "bearer", scopes: [] }]);
});

test("an operation without its own security inherits the document's descriptors, never a secret", () => {
  const manifest = buildPlaygroundManifest(operation("listPets"));
  assert.deepEqual(
    manifest.security.map((security) => [security.scheme, security.kind, security.field]),
    [
      ["bearerAuth", "bearer", undefined],
      ["apiKeyAuth", "apiKey", "X-API-Key"],
    ],
  );
  const serialized = JSON.stringify(manifest);
  assert.doesNotMatch(serialized, /secret|token\s*[:=]\s*["'][^"']+["']|Bearer [A-Za-z0-9._-]{8,}/i);
});

test("the body and the OAuth descriptors are exposed as data", () => {
  const create = buildPlaygroundManifest(operation("createPet"));
  assert.equal(create.body?.required, true);
  assert.equal(create.body?.content[0]!.type, "application/json");
  assert.deepEqual(create.body?.content[0]!.schema?.required, ["name"]);

  const read = readApiReference(fixture, "fixtures/api-playground/openapi.yaml");
  const document = read.document!;
  const oauth = buildPlaygroundManifest({
    ...document.operations[0]!,
    security: [
      {
        name: "oauth",
        kind: "oauth2",
        scopes: ["pets:read"],
        authorizationUrl: "https://auth.example.com/authorize",
        tokenUrl: "https://auth.example.com/token",
      },
    ],
  }).security.at(-1);
  assert.equal(oauth?.kind, "oauth2");
  assert.deepEqual(oauth?.scopes, ["pets:read"]);
  assert.equal(oauth?.tokenUrl, "https://auth.example.com/token");
});

test("labels are stable, human, and never empty", () => {
  assert.equal(playgroundLabel("petId"), "Pet Id");
  assert.equal(playgroundLabel("X-API-Key"), "X API Key");
  assert.equal(playgroundLabel("__"), "__");
});
