import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { buildToolModule } from "../../src/tools/build-module.ts";
import { checkBudget, DEFAULT_DATA_BYTES, DEFAULT_MODULE_BYTES, formatBytes, sizeReport } from "../../src/tools/budget.ts";
import { buildToolData } from "../../src/tools/data-files.ts";

/** A temporary site source holding the given files. */
function source(files: Readonly<Record<string, Uint8Array | string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "tool-data-"));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  return dir;
}

const BINARY = new Uint8Array([0, 255, 13, 10, 128, 1, 2, 3]);

test("a data file is copied byte for byte and its URL is right at a domain root", async () => {
  const dir = source({ "tool/rules.json": '{ "a" : 1 }\r\n', "tool/blob.bin": BINARY });
  try {
    const built = await buildToolData({ source: dir, name: "tool-tool", base: "", data: ["tool/rules.json", "tool/blob.bin"] });
    assert.deepEqual(built.diagnostics, []);
    const entries = [...built.files];
    assert.equal(entries.length, 2);
    const blob = entries.find(([path]) => path.includes("blob."))!;
    assert.deepEqual([...blob[1]], [...BINARY]);
    const rules = entries.find(([path]) => path.includes("rules."))!;
    assert.equal(new TextDecoder().decode(rules[1]), '{ "a" : 1 }\r\n', "line endings and spacing are untouched");
    assert.match(rules[0], /^assets\/tools\/tool-tool\/data\/rules\.[0-9a-f]{10}\.json$/);
    assert.deepEqual(Object.keys(built.map), ["tool/blob.bin", "tool/rules.json"]);
    assert.equal(built.map["tool/rules.json"], `/${rules[0]}`);
    assert.equal(built.bytes, BINARY.byteLength + 13);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("under a nested base the URL carries the base and the path does not", async () => {
  const dir = source({ "tool/rules.json": "{}\n" });
  try {
    const built = await buildToolData({ source: dir, name: "tool-tool", base: "/sample/docs", data: ["tool/rules.json"] });
    const [path] = [...built.files.keys()];
    assert.ok(path!.startsWith("assets/tools/"));
    assert.equal(built.map["tool/rules.json"], `/sample/docs/${path}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a different content gives a different name, the same content the same name", async () => {
  const dir = source({ "tool/a.json": "1\n" });
  try {
    const one = await buildToolData({ source: dir, name: "t", base: "", data: ["tool/a.json"] });
    const again = await buildToolData({ source: dir, name: "t", base: "", data: ["tool/a.json", "tool/a.json"] });
    assert.deepEqual([...one.files.keys()], [...again.files.keys()]);
    writeFileSync(join(dir, "tool/a.json"), "2\n");
    const two = await buildToolData({ source: dir, name: "t", base: "", data: ["tool/a.json"] });
    assert.notDeepEqual([...one.files.keys()], [...two.files.keys()]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unreadable data file is tool.data-missing", async () => {
  const dir = source({});
  try {
    const built = await buildToolData({ source: dir, name: "t", base: "", data: ["tool/gone.json"] });
    assert.deepEqual(built.diagnostics.map((d) => d.id), ["tool.data-missing"]);
    assert.equal(built.files.size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an over-budget module fails with the measured and the allowed size, and data is not counted against it", async () => {
  const filler = `export const text = "${"x".repeat(5000)}";\n`;
  const dir = source({ "site/tool/tool.ts": filler, "site/tool/big.bin": new Uint8Array(100_000) });
  try {
    const built = await buildToolModule({ root: dir, source: join(dir, "site"), module: "tool/tool.ts", base: "" });
    const data = await buildToolData({ source: join(dir, "site"), name: built.name, base: "", data: ["tool/big.bin"] });
    const over = checkBudget({ tool: "demo", moduleBytes: built.bytes, dataBytes: data.bytes, maxModuleBytes: 1000, maxDataBytes: DEFAULT_DATA_BYTES });
    assert.deepEqual(over.map((d) => d.id), ["tool.over-budget"]);
    assert.match(over[0]!.message, new RegExp(`${built.bytes} bytes.*allowed 1000 bytes`));
    assert.deepEqual(checkBudget({ tool: "demo", moduleBytes: built.bytes, dataBytes: data.bytes, maxModuleBytes: DEFAULT_MODULE_BYTES, maxDataBytes: DEFAULT_DATA_BYTES }), []);
    const tooMuchData = checkBudget({ tool: "demo", moduleBytes: 10, dataBytes: 2000, maxModuleBytes: 100, maxDataBytes: 1000 });
    assert.deepEqual(tooMuchData.map((d) => d.id), ["tool.data-over-budget"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the measured sizes are reported, and a module at the limit passes", () => {
  const sizes = { tool: "demo", moduleBytes: 1000, dataBytes: 2048, maxModuleBytes: 1000, maxDataBytes: DEFAULT_DATA_BYTES };
  assert.deepEqual(checkBudget(sizes), []);
  const report = sizeReport({ ...sizes, pos: { file: "a.md", line: 1, column: 1, endLine: 2, endColumn: 1 } });
  assert.equal(report.severity, "info");
  assert.equal(report.id, "tool.size");
  assert.match(report.message, /module 1000 bytes of 1000 allowed.*data 2048 bytes of 10485760 allowed/);
  assert.equal(report.pos?.file, "a.md");
  assert.equal(formatBytes(12), "12 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MB");
});
