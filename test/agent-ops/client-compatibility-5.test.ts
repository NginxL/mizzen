// acc-029-client-compatibility-5: unsupported versions, malformed payloads, and disconnects answer with stable codes and never leak a stack or a credential.
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { copyFixture, harness } from "../mcp-helpers.ts";

const SECRET = "sk-live-abcdefghijklmnop";

test("an unsupported version is answered with a stable code and the newest version", { timeout: 180_000 }, async () => {
  const server = await harness(copyFixture("docs-site"));
  try {
    const older = (await server.rpc("initialize", { protocolVersion: "2024-11-05", clientInfo: { name: "old", version: "1" } })).result;
    assert.equal(older.protocolVersion, "2024-11-05");
    assert.deepEqual(older._meta.mizzen.problems, []);

    const unknown = (await server.rpc("initialize", { protocolVersion: "1999-01-01", clientInfo: { name: "old", version: "1" } })).result;
    assert.equal(unknown.protocolVersion, "2025-06-18");
    assert.deepEqual(unknown._meta.mizzen.problems.map((problem: { code: string }) => problem.code), ["client.protocol-version-fallback"]);

    const malformed = (await server.rpc("initialize", { protocolVersion: 1, clientInfo: { name: "old", version: "1" } })).result;
    assert.equal(malformed._meta.mizzen.problems[0].code, "client.protocol-version-invalid");
  } finally {
    await server.close();
  }
});

test("a malformed payload and a disconnect answer with stable codes, no stack, and no credential", { timeout: 180_000 }, async () => {
  const server = await harness(copyFixture("docs-site"));
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: string[] = [];
  output.on("data", (chunk: Buffer) => lines.push(chunk.toString()));
  try {
    const invalid = (await server.rpc("initialize", [] as unknown as Record<string, unknown>)) as { error: { code: number; data: { code: string; message: string } } };
    assert.equal(invalid.error.code, -32602);
    assert.equal(invalid.error.data.code, "invalid-params");
    assert.equal(invalid.error.data.message, "initialize needs a JSON object of parameters.");

    const served = server.server.serve(input, output);
    input.write(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"x","version":"1"},"_meta":{"token":"${SECRET}","authorization":"Bearer ${SECRET}"}}}\n`);
    input.end("{ this is not json\n");
    await served;

    const messages = lines.join("").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(messages.length, 2, "one initialize answer and one parse refusal, with nothing after the disconnect");
    const refusal = messages.find((message) => message.error !== undefined);
    assert.equal(refusal?.error.data.code, "parse-error");
    const text = lines.join("");
    assert.ok(!/^\s+at\s/m.test(text), "no stack trace");
    assert.ok(!text.includes(SECRET), "no credential");
  } finally {
    await server.close();
  }
});
