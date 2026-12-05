import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateScope, type Scope } from "../../scripts/acceptance.ts";
import { CASES } from "../../scripts/acceptance/cases.ts";
import { buildAsyncApiReferencePages } from "../../src/api-reference/pages.ts";
import { readAsyncApiReference } from "../../src/api-reference/read.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const id = "acc-030-asyncapi-reference";

test(`${id} runs through the compiled package and records its result in the release gate`, () => {
  const dir = mkdtempSync(join(tmpdir(), "mizzen-asyncapi-package-"));
  try {
    execFileSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", join(root, "tsconfig.build.json"), "--outDir", join(dir, "dist")]);
    for (const path of ["package.json", "bin", "schema"]) cpSync(join(root, path), join(dir, path), { recursive: true });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "junction");
    const observed = JSON.parse(execFileSync(process.execPath, [
      join(root, "scripts/acceptance.ts"), "--case", id, "--mizzen", join(dir, "bin/mizzen.js"), "--json",
    ], { encoding: "utf8" }));
    assert.deepEqual(observed.problems, []);
    assert.deepEqual(observed.cases, [{ id, ok: true, detail: "3 operations built; asyncapi.reference-missing at unresolved.yaml:10:15" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the release scope requires a registered AsyncAPI case", () => {
  const scope = JSON.parse(readFileSync(join(root, "release/scope.json"), "utf8")) as Scope;
  const cases = CASES.map((entry) => entry.id);
  const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  assert.ok(validateScope(scope, cases.filter((entry) => entry !== id), changelog).includes(`asyncapi-reference: unknown case ${id}`));
  assert.ok(validateScope({ ...scope, features: scope.features.filter((entry) => entry.case !== id) }, cases, changelog).includes(`case ${id}: no shipped feature runs it`));
});

test("reads AsyncAPI 2.x and 3.0 deterministically and reports positioned diagnostics", () => {
  const v3 = readFileSync(new URL("../fixtures/verified-change/asyncapi-reference/orders.yaml", import.meta.url), "utf8");
  const parsed = readAsyncApiReference(v3, "orders.yaml");
  assert.equal(parsed.diagnostics.length, 0);
  assert.ok(parsed.document);
  const pages = buildAsyncApiReferencePages(parsed.document);
  assert.deepEqual(pages.pages.map((page) => page.url), ["/reference/receiveOrderCancelled/", "/reference/receiveOrderCreated/", "/reference/sendOrderCreated/"]);

  const v2 = `asyncapi: "2.6.0"
info:
  title: Legacy Events
  version: "0.1.0"
servers:
  prod:
    url: mqtt.example.com
    protocol: mqtt
channels:
  user/signedup:
    publish:
      operationId: publishUserSignedUp
      summary: Publish signup
      message:
        $ref: "#/components/messages/UserSignedUp"
components:
  messages:
    UserSignedUp:
      name: UserSignedUp
      payload:
        schemaFormat: application/vnd.apache.avro;version=1.9.0
        schema:
          type: record
`;
  const v2Read = readAsyncApiReference(v2, "legacy.yaml");
  assert.ok(v2Read.document);
  assert.equal(v2Read.document.operations[0]?.id, "publishUserSignedUp");
  assert.equal(v2Read.diagnostics[0]?.id, "asyncapi.unsupported");
  assert.equal(v2Read.diagnostics[0]?.severity, "warning");

  const external = readAsyncApiReference(v3.replace("#/components/messages/OrderCreated", "https://example.org/msg.yaml"), "orders.yaml");
  assert.equal(external.document, undefined);
  assert.equal(external.diagnostics[0]?.id, "asyncapi.reference-external");

  const badVersion = readAsyncApiReference('asyncapi: "1.2.0"\ninfo:\n  title: Old\n  version: "1.0.0"\nchannels: {}\n', "old.yaml");
  assert.equal(badVersion.document, undefined);
  assert.equal(badVersion.diagnostics[0]?.id, "asyncapi.unsupported-version");
  assert.equal(badVersion.diagnostics[0]?.pos?.line, 1);

  const duplicate = readAsyncApiReference(`asyncapi: 3.0.0
info:
  title: Dup
  version: 1.0.0
channels:
  c:
    address: c
operations:
  SendOrder:
    action: send
    channel:
      $ref: "#/channels/c"
  sendorder:
    action: receive
    channel:
      $ref: "#/channels/c"
`, "dup.yaml");
  assert.equal(duplicate.document, undefined);
  assert.equal(duplicate.diagnostics[0]?.id, "asyncapi.duplicate-id");
});
