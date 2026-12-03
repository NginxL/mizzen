// acc-029-api-playground-6: an approved request runs through the host adapter, and the static build stays offline.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  buildPlaygroundManifest,
  buildPlaygroundRequest,
  executePlaygroundRequest,
} from "../../src/api-reference/playground.ts";
import { readApiReference } from "../../src/api-reference/read.ts";
import type { PlaygroundRequest, PlaygroundTransportResponse } from "../../src/contracts/render.ts";
import { build } from "../../src/pipeline/build.ts";

const fixture = readFileSync(new URL("../../fixtures/api-playground/openapi.yaml", import.meta.url), "utf8");
const read = readApiReference(fixture, "fixtures/api-playground/openapi.yaml");
const getPet = buildPlaygroundManifest(read.document!.operations.find((operation) => operation.id === "getPet")!);

function request(): PlaygroundRequest {
  return buildPlaygroundRequest(getPet, {
    server: "https://api.example.com/v1",
    fields: { "path:petId": "rex" },
    credentials: { bearerAuth: "adapter-secret-token" },
  }).request!;
}

function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

test("the adapter receives the authorized request and returns status, headers, body, and time", async () => {
  let sent: PlaygroundRequest | undefined;
  const response: PlaygroundTransportResponse = {
    status: 200,
    headers: { "content-type": "application/json" },
    body: '{"id":"rex","name":"Rex"}',
    durationMs: 12,
  };
  const execution = await executePlaygroundRequest(request(), (applied) => {
    sent = applied;
    return response;
  });
  assert.equal(sent?.headers.Authorization, "Bearer adapter-secret-token");
  assert.equal(sent?.credentials, undefined);
  assert.equal(execution.response?.status, 200);
  assert.equal(execution.response?.body, '{"id":"rex","name":"Rex"}');
  assert.equal(execution.durationMs, 12);
  assert.equal(execution.error, undefined);
  assert.equal(execution.request.credentials?.[0]?.value, "adapter-secret-token");
});

test("a transport failure is returned rather than thrown", async () => {
  const execution = await executePlaygroundRequest(request(), () => {
    throw new TypeError("Failed to fetch");
  });
  assert.equal(execution.response, undefined);
  assert.match(String(execution.error), /Failed to fetch/);
  assert.ok(execution.durationMs >= 0);
});

test("a whole static build with a playground page performs no network request", async () => {
  const parent = mkdtempSync(join(tmpdir(), "api-playground-6-"));
  const original = globalThis.fetch;
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
      "layouts/api-reference.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
      "layouts/api-reference-index.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const root = join(parent, "site");
    tree(root, {
      "mizzen.yml": "title: Playground\nurl: https://example.org\napiReference:\n  source: api/openapi.yaml\n",
      "api/openapi.yaml": fixture,
    });
    globalThis.fetch = (() => {
      throw new Error("the build must not use the network");
    }) as typeof fetch;
    const result = await build({ root, out: join(parent, "out"), themeRoot: theme, defaultLayout: "doc" });
    assert.deepEqual(result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"), []);
    assert.ok(result.files.includes("reference/getPet/index.html"));
  } finally {
    globalThis.fetch = original;
    rmSync(parent, { recursive: true, force: true });
  }
});
