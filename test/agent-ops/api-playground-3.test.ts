// acc-029-api-playground-3: server templates resolve from explicit values or environment declarations, and the build keeps only the template.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildPlaygroundManifest, resolvePlaygroundServer } from "../../src/api-reference/playground.ts";
import { readApiReference } from "../../src/api-reference/read.ts";

const fixture = readFileSync(new URL("../../fixtures/api-playground/openapi.yaml", import.meta.url), "utf8");
const read = readApiReference(fixture, "fixtures/api-playground/openapi.yaml");
const manifest = buildPlaygroundManifest(read.document!.operations.find((operation) => operation.id === "getPet")!);

test("the default, an explicit value, and an environment declaration each resolve the server URL", () => {
  assert.deepEqual(resolvePlaygroundServer(manifest), {
    url: "https://eu.api.example.com/v1",
    problems: [],
  });
  assert.deepEqual(resolvePlaygroundServer(manifest, { values: { region: "us" } }), {
    url: "https://us.api.example.com/v1",
    problems: [],
  });
  assert.deepEqual(resolvePlaygroundServer(manifest, { values: { region: "${PET_REGION}" }, environment: { PET_REGION: "us" } }), {
    url: "https://us.api.example.com/v1",
    problems: [],
  });
});

test("the second declared server resolves unchanged, and an unknown index is refused", () => {
  assert.deepEqual(resolvePlaygroundServer(manifest, { index: 1 }), {
    url: "https://staging.api.example.com/v1",
    problems: [],
  });
  const outOfRange = resolvePlaygroundServer(manifest, { index: 9 });
  assert.equal(outOfRange.url, undefined);
  assert.deepEqual(outOfRange.problems.map((item) => [item.code, item.field]), [["playground.server", ""]]);
});

test("a value outside the declared set, an unset environment value, and a missing variable each fail at the variable", () => {
  const outside = resolvePlaygroundServer(manifest, { values: { region: "mars" } });
  assert.equal(outside.url, undefined);
  assert.deepEqual(outside.problems.map((item) => [item.code, item.field]), [["playground.server-value", "server:region"]]);

  const unset = resolvePlaygroundServer(manifest, { values: { region: "${PET_REGION}" } });
  assert.deepEqual(unset.problems.map((item) => [item.code, item.field]), [["playground.environment", "server:region"]]);

  const noDefault = buildPlaygroundManifest({
    ...read.document!.operations[0]!,
    servers: [{ url: "https://{tenant}.api.example.com", variables: [{ name: "tenant" }] }],
  });
  const missing = resolvePlaygroundServer(noDefault);
  assert.deepEqual(missing.problems.map((item) => [item.code, item.field]), [["playground.server-variable", "server:tenant"]]);
});

test("the build keeps the template and public defaults, never an environment value", () => {
  const serialized = JSON.stringify(manifest);
  assert.match(serialized, /\{region\}/);
  assert.match(serialized, /"default":"eu"/);
  assert.doesNotMatch(serialized, /PET_REGION|PET_SECRET_VALUE|staging-secret/);
  const resolved = resolvePlaygroundServer(manifest, {
    values: { region: "${PET_REGION}" },
    environment: { PET_REGION: "us", PET_SECRET_VALUE: "staging-secret" },
  });
  assert.equal(resolved.url, "https://us.api.example.com/v1");
  assert.doesNotMatch(JSON.stringify(manifest), /staging-secret/);
});
