// acc-029-api-playground: the installed build feeds a host harness that resolves a server, checks a request, renders a sample, executes a mock call, and shows a declared response without leaking the fixture secret.
// acc-029-api-playground-10: a representative request and response validate end to end, and the fixture secret is absent from artifacts and logs.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  applyPlaygroundCredentials,
  buildPlaygroundRequest,
  buildPlaygroundView,
  evaluatePlaygroundExecution,
  executePlaygroundRequest,
  redactPlaygroundRequest,
  renderPlaygroundCodeSamples,
  resolvePlaygroundServer,
} from "../../src/api-reference/playground.ts";
import type { PlaygroundManifest, PlaygroundRequest } from "../../src/contracts/render.ts";
import { build } from "../../src/pipeline/build.ts";

const fixture = readFileSync(new URL("../../fixtures/api-playground/openapi.yaml", import.meta.url), "utf8");
const SECRET = "fixture-secret-token";
const FIELDS = { "path:petId": "rex", "query:fields": "full", "query:limit": "5", "header:X-Trace": "trace-e2e" };

function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** Builds the fixture site and returns its output, the operation's page, and the manifest the theme received. */
async function site(): Promise<{ out: string; files: readonly string[]; html: string; manifest: PlaygroundManifest }> {
  const parent = mkdtempSync(join(tmpdir(), "api-playground-10-"));
  const theme = join(parent, "theme");
  tree(theme, {
    "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
    "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    "layouts/api-reference.ts":
      'export default (p: any) => `<html><body><script type="application/json" id="playground">${JSON.stringify(p.page.frontMatter.apiReference.playground)}</script></body></html>`;\n',
    "layouts/api-reference-index.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
  });
  const root = join(parent, "site");
  tree(root, {
    "mizzen.yml": "title: Playground\nurl: https://example.org\napiReference:\n  source: api/openapi.yaml\n",
    "api/openapi.yaml": fixture,
  });
  const out = join(parent, "out");
  const result = await build({ root, out, themeRoot: theme, defaultLayout: "doc" });
  assert.deepEqual(result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"), []);
  const html = readFileSync(join(out, "reference/getPet/index.html"), "utf8");
  const match = /<script type="application\/json" id="playground">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(match);
  return { out, files: result.files, html, manifest: JSON.parse(match[1]!) as PlaygroundManifest };
}

test("a built operation runs from manifest to validated response, and its secret stays out of artifacts and logs", async () => {
  const built = await site();
  try {
    assert.equal(built.manifest.version, 1);
    assert.deepEqual(built.manifest.security.map((security) => [security.scheme, security.kind]), [
      ["bearerAuth", "bearer"],
    ]);

    const server = resolvePlaygroundServer(built.manifest, { values: { region: "${PET_REGION}" }, environment: { PET_REGION: "eu" } });
    assert.equal(server.url, "https://eu.api.example.com/v1");

    const request = buildPlaygroundRequest(built.manifest, {
      server: server.url,
      fields: FIELDS,
      credentials: { bearerAuth: SECRET },
    });
    assert.deepEqual(request.problems, []);
    assert.equal(request.request?.url, "https://eu.api.example.com/v1/pets/rex?fields=full&limit=5");
    assert.doesNotMatch(JSON.stringify(redactPlaygroundRequest(request.request!)), new RegExp(SECRET));

    const samples = renderPlaygroundCodeSamples(request.request!, ["curl", "javascript", "python"]);
    assert.equal(samples.length, 3);
    assert.ok(samples.every((sample) => !sample.code.includes(SECRET) && sample.code.includes("<BEARER_TOKEN>")));

    let sent: PlaygroundRequest | undefined;
    const execution = await executePlaygroundRequest(request.request!, (applied) => {
      sent = applied;
      return {
        status: 200,
        headers: { "content-type": "application/json" },
        body: '{"id":"rex","name":"Rex","tag":"dog"}',
        durationMs: 17,
      };
    });
    assert.equal(sent?.headers.Authorization, `Bearer ${SECRET}`);

    const outcome = evaluatePlaygroundExecution(built.manifest, execution);
    assert.equal(outcome.ok, true);
    assert.deepEqual(outcome.response?.body, { kind: "json", value: { id: "rex", name: "Rex", tag: "dog" } });
    assert.equal(outcome.response?.declaredStatus, "200");

    const view = buildPlaygroundView(built.manifest, { values: FIELDS, outcome });
    assert.equal(view.status.state, "success");
    assert.equal(view.status.text, "The response matched status 200.");
    assert.equal(view.fields.length, 4);
    assert.ok(view.fields.every((field) => field.label !== "" && field.id.startsWith("playground-field-")));

    const logRecord = redactPlaygroundRequest(sent!);
    assert.equal(logRecord.headers.Authorization, "<redacted>");
    const logs = JSON.stringify({ request: logRecord, samples, outcome, view, diagnostics: built.files });
    for (const text of [logs, JSON.stringify(view), JSON.stringify(samples), JSON.stringify(built.manifest)]) {
      assert.doesNotMatch(text, new RegExp(SECRET), "the fixture secret leaked");
    }
    for (const file of built.files.filter((name) => name.endsWith(".html"))) {
      assert.doesNotMatch(readFileSync(join(built.out, file), "utf8"), new RegExp(SECRET), file);
    }
    assert.doesNotMatch(built.html, new RegExp(SECRET));
  } finally {
    rmSync(dirname(built.out), { recursive: true, force: true });
  }
});

test("an invalid request fails before the transport runs and the view explains it as text", async () => {
  const built = await site();
  try {
    const request = buildPlaygroundRequest(built.manifest, { server: "https://eu.api.example.com/v1", fields: { "path:petId": "Rex 1" } });
    assert.equal(request.request, undefined);
    let calls = 0;
    if (request.request !== undefined) calls += 1;
    assert.equal(calls, 0);

    const view = buildPlaygroundView(built.manifest, {
      values: { "path:petId": "Rex 1" },
      problems: request.problems,
    });
    assert.equal(view.status.state, "invalid");
    assert.match(view.status.text, /Fix 1 problem/);
    assert.equal(view.fields.find((field) => field.key === "path:petId")?.errors.length, 1);
  } finally {
    rmSync(dirname(built.out), { recursive: true, force: true });
  }
});

test("apply attaches the secret only at the last step, and the log form never carries it", () => {
  const built = {
    version: 1 as const,
    operation: { id: "getPet", method: "get" as const, path: "/pets/{petId}", url: "/reference/getPet/", title: "Get a pet", deprecated: false },
    servers: [{ url: "https://api.example.com/v1", variables: [] }],
    parameters: [
      {
        name: "petId",
        in: "path" as const,
        required: true,
        deprecated: false,
        label: "Pet Id",
        schema: { required: [], properties: [] },
      },
    ],
    responses: [{ status: "200", description: "OK", content: [{ type: "application/json" }] }],
    security: [{ scheme: "token", kind: "apiKey" as const, in: "header" as const, field: "X-Token", scopes: [] }],
  };
  const request = buildPlaygroundRequest(built, {
    server: "https://api.example.com/v1",
    fields: { "path:petId": "rex" },
    credentials: { token: SECRET },
  }).request!;
  assert.equal(request.headers["X-Token"], undefined);
  assert.equal(applyPlaygroundCredentials(request).headers["X-Token"], SECRET);
  assert.doesNotMatch(JSON.stringify(redactPlaygroundRequest(request)), new RegExp(SECRET));
  assert.doesNotMatch(JSON.stringify(redactPlaygroundRequest(applyPlaygroundCredentials(request))), new RegExp(SECRET));
});
