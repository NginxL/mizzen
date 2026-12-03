// acc-029-api-playground-4: security schemes arrive as descriptors, and a submitted credential stays out of the manifest until the authorized send step.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  applyPlaygroundCredentials,
  buildPlaygroundManifest,
  buildPlaygroundRequest,
} from "../../src/api-reference/playground.ts";
import { readApiReference } from "../../src/api-reference/read.ts";
import type { PlaygroundManifest, PlaygroundSecurity } from "../../src/contracts/render.ts";

const fixture = readFileSync(new URL("../../fixtures/api-playground/openapi.yaml", import.meta.url), "utf8");
const read = readApiReference(fixture, "fixtures/api-playground/openapi.yaml");
const operation = (id: string) => read.document!.operations.find((entry) => entry.id === id)!;
const getPet = buildPlaygroundManifest(operation("getPet"));
const listPets = buildPlaygroundManifest(operation("listPets"));

/** A manifest with one custom security descriptor. */
function withSecurity(security: PlaygroundSecurity): PlaygroundManifest {
  return { ...listPets, security: [security] };
}

test("bearer, API key, OAuth, and OIDC arrive as descriptors with their URLs and no value", () => {
  assert.deepEqual(listPets.security, [
    { scheme: "bearerAuth", kind: "bearer", scopes: [] },
    { scheme: "apiKeyAuth", kind: "apiKey", in: "header", field: "X-API-Key", scopes: [] },
  ]);
  const serialized = JSON.stringify(listPets);
  assert.doesNotMatch(serialized, /"value"|secret|Bearer [A-Za-z0-9._-]{8,}/i);

  const oauth = buildPlaygroundManifest({
    ...operation("listPets"),
    security: [
      {
        name: "oauth",
        kind: "oauth2",
        scopes: ["pets:read"],
        authorizationUrl: "https://auth.example.com/authorize",
        tokenUrl: "https://auth.example.com/token",
      },
      { name: "oidc", kind: "openIdConnect", scopes: [], openIdConnectUrl: "https://auth.example.com/.well-known/openid-configuration" },
    ],
  }).security;
  assert.deepEqual(oauth.map((entry) => [entry.kind, entry.tokenUrl]), [
    ["oauth2", "https://auth.example.com/token"],
    ["openIdConnect", undefined],
  ]);
  assert.doesNotMatch(JSON.stringify(oauth), /secret|credential/i);
});

test("a submitted credential stays aside until apply, so the request text carries no secret", () => {
  const result = buildPlaygroundRequest(getPet, {
    server: "https://api.example.com/v1",
    fields: { "path:petId": "rex" },
    credentials: { bearerAuth: "runtime-secret-token" },
  });
  const request = result.request!;
  assert.equal(request.url, "https://api.example.com/v1/pets/rex");
  assert.deepEqual(request.headers, {});
  assert.deepEqual(request.credentials, [
    { scheme: "bearerAuth", kind: "bearer", value: "runtime-secret-token" },
  ]);
  assert.doesNotMatch(JSON.stringify({ url: request.url, headers: request.headers }), /runtime-secret-token/);

  const applied = applyPlaygroundCredentials(request);
  assert.deepEqual(applied.headers, { Authorization: "Bearer runtime-secret-token" });
  assert.equal(applied.credentials, undefined);
});

test("API key, basic, and cookie schemes attach at the declared location when applied", () => {
  const header = buildPlaygroundRequest(listPets, {
    server: "https://api.example.com/v1",
    credentials: { apiKeyAuth: "header-secret" },
  }).request!;
  assert.deepEqual(applyPlaygroundCredentials(header).headers["X-API-Key"], "header-secret");

  const query = buildPlaygroundRequest(withSecurity({ scheme: "queryKey", kind: "apiKey", in: "query", field: "api_key", scopes: [] }), {
    server: "https://api.example.com/v1",
    credentials: { queryKey: "query-secret" },
  }).request!;
  assert.doesNotMatch(query.url, /query-secret/);
  assert.equal(applyPlaygroundCredentials(query).url, "https://api.example.com/v1/pets?api_key=query-secret");

  const cookie = buildPlaygroundRequest(withSecurity({ scheme: "cookieKey", kind: "apiKey", in: "cookie", field: "session", scopes: [] }), {
    server: "https://api.example.com/v1",
    credentials: { cookieKey: "cookie-secret" },
  }).request!;
  assert.deepEqual(applyPlaygroundCredentials(cookie).headers, { Cookie: "session=cookie-secret" });

  const basic = buildPlaygroundRequest(withSecurity({ scheme: "basicAuth", kind: "basic", scopes: [] }), {
    server: "https://api.example.com/v1",
    credentials: { basicAuth: "user:pass" },
  }).request!;
  assert.deepEqual(applyPlaygroundCredentials(basic).headers, { Authorization: "Basic dXNlcjpwYXNz" });
});

test("an OAuth access token is attached as a bearer value, and an undeclared scheme is refused", () => {
  const oauth = buildPlaygroundRequest(withSecurity({ scheme: "oauth", kind: "oauth2", scopes: ["pets:read"] }), {
    server: "https://api.example.com/v1",
    credentials: { oauth: "access-token-value" },
  }).request!;
  assert.deepEqual(applyPlaygroundCredentials(oauth).headers, { Authorization: "Bearer access-token-value" });

  const unknown = buildPlaygroundRequest(getPet, {
    server: "https://api.example.com/v1",
    fields: { "path:petId": "rex" },
    credentials: { ghost: "x" },
  });
  assert.deepEqual(unknown.problems.map((item) => [item.code, item.field]), [["playground.unknown-credential", "security:ghost"]]);
});
