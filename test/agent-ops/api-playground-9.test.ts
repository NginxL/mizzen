// acc-029-api-playground-9: the renderer contract carries labels, field errors, tab order, and a status that reads as text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildPlaygroundManifest,
  buildPlaygroundRequest,
  buildPlaygroundView,
  evaluatePlaygroundExecution,
} from "../../src/api-reference/playground.ts";
import { readApiReference } from "../../src/api-reference/read.ts";
import type { PlaygroundView } from "../../src/contracts/render.ts";

const fixture = readFileSync(new URL("../../fixtures/api-playground/openapi.yaml", import.meta.url), "utf8");
const read = readApiReference(fixture, "fixtures/api-playground/openapi.yaml");
const getPet = buildPlaygroundManifest(read.document!.operations.find((operation) => operation.id === "getPet")!);
const createPet = buildPlaygroundManifest(read.document!.operations.find((operation) => operation.id === "createPet")!);

/** A consumer harness that only uses the public view data: labelled controls in view order and a live status. */
function harness(view: PlaygroundView): string {
  const controls = view.fields.map(
    (field) =>
      `<label for="${field.id}">${field.label}</label><input id="${field.id}" aria-describedby="${field.describedBy.join(" ")}"${field.required ? " required" : ""}>`,
  );
  if (view.body !== undefined) {
    controls.push(
      `<label for="${view.body.id}">${view.body.label}</label><textarea id="${view.body.id}" aria-describedby="${view.body.describedBy.join(" ")}"></textarea>`,
    );
  }
  return `${controls.join("")}<p role="status" data-tone="${view.status.tone}">${view.status.text}</p>`;
}

test("every control has a unique id and a label, in tab order, and the status is idle text", () => {
  const view = buildPlaygroundView(getPet);
  assert.equal(view.title, "Get a pet");
  assert.deepEqual(view.fields.map((field) => field.label), ["Pet Id", "Fields", "Limit", "X Trace"]);
  assert.equal(new Set(view.fields.map((field) => field.id)).size, view.fields.length);
  assert.ok(view.fields.every((field) => field.label !== "" && field.id.startsWith("playground-field-")));
  assert.equal(view.fields[0]!.required, true);
  assert.deepEqual(view.fields[0]!.describedBy, ["playground-hint-path-petId"]);
  assert.equal(view.status.state, "idle");
  assert.equal(view.status.text, "Not sent yet.");
  assert.deepEqual(view.servers.map((server) => [server.index, server.selected]), [[0, true], [1, false]]);
  const inherited = buildPlaygroundView(buildPlaygroundManifest(read.document!.operations.find((operation) => operation.id === "listPets")!));
  assert.deepEqual(inherited.security.map((security) => [security.label, security.kind]), [
    ["Bearer Auth", "bearer"],
    ["Api Key Auth", "apiKey"],
  ]);

  const created = buildPlaygroundView(createPet);
  assert.equal(created.body?.label, "Request body");
  assert.equal(created.body?.required, true);
  assert.equal(created.body?.describedBy[0], "playground-hint-body");

  const html = harness(view);
  assert.match(html, /<label for="playground-field-path-petId">Pet Id<\/label>/);
  assert.match(html, /role="status"/);
});

test("a failed check is attached to its field and repeated in the status as text", () => {
  const built = buildPlaygroundRequest(getPet, {
    server: "https://api.example.com/v1",
    fields: { "path:petId": "Rex 1", "query:limit": "0" },
  });
  const view = buildPlaygroundView(getPet, { values: { "path:petId": "Rex 1", "query:limit": "0" }, problems: built.problems });
  const petId = view.fields.find((field) => field.key === "path:petId")!;
  assert.equal(view.status.state, "invalid");
  assert.equal(view.status.tone, "danger");
  assert.equal(view.status.text, "Fix 2 problems before sending.");
  assert.equal(petId.errors.length, 1);
  assert.match(petId.errors[0]!, /Pet Id/);
  assert.ok(petId.describedBy.includes(petId.errorId));
  assert.equal(petId.value, "Rex 1");

  const withBody = buildPlaygroundRequest(createPet, { server: "https://api.example.com/v1", body: "{}" });
  const bodyView = buildPlaygroundView(createPet, { body: "{}", problems: withBody.problems });
  assert.equal(bodyView.body?.errors.length, 1);
  assert.ok(bodyView.body?.describedBy.includes(bodyView.body.errorId));
});

test("running, success, and failure each have their own text, never color alone", () => {
  const running = buildPlaygroundView(getPet, { running: true });
  assert.deepEqual(running.status, { state: "running", text: "Sending the request…", tone: "neutral" });

  const outcome = evaluatePlaygroundExecution(getPet, {
    request: buildPlaygroundRequest(getPet, { server: "https://api.example.com/v1", fields: { "path:petId": "rex" } }).request!,
    response: { status: 200, headers: { "content-type": "application/json" }, body: '{"id":"rex","name":"Rex"}', durationMs: 4 },
    durationMs: 4,
  });
  const success = buildPlaygroundView(getPet, { outcome });
  assert.equal(success.status.state, "success");
  assert.equal(success.status.text, "The response matched status 200.");
  assert.equal(success.status.tone, "success");
  assert.deepEqual(success.response?.body, { kind: "json", value: { id: "rex", name: "Rex" } });

  const failed = buildPlaygroundView(getPet, {
    outcome: evaluatePlaygroundExecution(
      getPet,
      { request: buildPlaygroundRequest(getPet, { server: "https://api.example.com/v1", fields: { "path:petId": "rex" } }).request!, error: new TypeError("Failed to fetch"), durationMs: 1 },
    ),
  });
  assert.equal(failed.status.state, "error");
  assert.equal(failed.status.code, "playground.error.network");
  assert.match(failed.status.text, /network/);
  assert.equal(failed.response, undefined);
});

test("the public form data holds no credential value", () => {
  const view = buildPlaygroundView(getPet, {
    values: { "path:petId": "rex" },
    problems: [],
  });
  assert.doesNotMatch(JSON.stringify(view), /token|secret|authorization/i);
});
