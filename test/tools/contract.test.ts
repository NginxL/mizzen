import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import { THEME_CONTRACT_MAJOR, TOOL_CONTRACT_VERSION } from "../../src/contracts/index.ts";
import type { ToolModule, ToolResult } from "../../src/contracts/index.ts";

const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const schema = JSON.parse(readFileSync(new URL("../../schema/tool-result.schema.json", import.meta.url), "utf8")) as { $id: string };
const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

/** SHA-256 of a source file with LF line endings. */
function declarationHash(path: string): string {
  const text = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  return createHash("sha256").update(text).digest("hex");
}

/** The recorded hash of a contract declaration. */
function recorded(name: string): string {
  return readFileSync(new URL(`../fixtures/theme-contract/${name}.sha256`, import.meta.url), "utf8").trim();
}

test("the tool contract version is 1 and is not the theme version", () => {
  assert.equal(TOOL_CONTRACT_VERSION, 1);
  assert.equal(THEME_CONTRACT_MAJOR, 1);
});

test("a module that satisfies ToolModule type-checks and runs", async () => {
  const module: ToolModule = {
    contractVersion: TOOL_CONTRACT_VERSION,
    name: "echo",
    inputs: ["paste", "file", "url"],
    accept: [".txt", "text/plain"],
    maxInputBytes: 1024,
    recordsSchema: "echo.schema.json",
    async run(input) {
      const text = input.kind === "paste" ? input.text : input.kind === "url" ? input.value : new TextDecoder().decode(input.bytes);
      return { status: "ok", message: "Echoed.", records: [{ text }] };
    },
  };
  const result = await module.run({ kind: "paste", text: "hi" }, { signal: new AbortController().signal, data: async () => new Uint8Array() });
  assert.deepEqual(result.records, [{ text: "hi" }]);
});

test("a sample result validates against the schema, and a bad one does not", () => {
  assert.equal(schema.$id, "https://velella.sh/mizzen/schema/tool-result.schema.json");
  const sample: ToolResult = {
    status: "ok",
    message: "Two rows.",
    records: [{ id: 1 }, { id: 2 }],
    summary: [{ label: "Rows", value: 2 }],
    groups: [{ label: "All", records: [0, 1] }],
    downloads: [{ name: "rows.csv", mediaType: "text/csv", text: "id\n1\n2\n" }],
  };
  assert.equal(validate(sample), true, JSON.stringify(validate.errors));
  assert.equal(validate({ status: "no-data", message: "Nothing.", records: [] }), true);
  assert.equal(validate({ status: "ok", message: "x", records: [], downloads: [{ name: "a", mediaType: "b", bytes: "AAEC" }] }), true);
  assert.equal(validate({ status: "maybe", message: "x", records: [] }), false);
  assert.equal(validate({ status: "ok", message: "x" }), false);
  assert.equal(validate({ status: "ok", message: "x", records: [], html: "<b>" }), false);
  assert.equal(validate({ status: "ok", message: "x", records: [], groups: [{ label: "g", records: [-1] }] }), false);
  assert.equal(validate({ status: "ok", message: "x", records: [], downloads: [{ name: "a", mediaType: "b", text: "t", bytes: "AA==" }] }), false);
});

test("the contract declarations match their recorded hashes", () => {
  assert.equal(declarationHash("src/contracts/tool.ts"), recorded("tool.ts"), "update test/fixtures/theme-contract/tool.ts.sha256 with the change");
  assert.equal(declarationHash("src/contracts/render.ts"), recorded("render.ts"), "update test/fixtures/theme-contract/render.ts.sha256 with the change");
  assert.equal(declarationHash("src/contracts/theme.ts"), recorded("theme.ts"), "update test/fixtures/theme-contract/theme.ts.sha256 with the change");
});
