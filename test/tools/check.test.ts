import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.ts";
import { checkTool, formatToolCheck } from "../../src/tools/check.ts";

/** A temporary site root holding the given files. */
function site(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "tool-check-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const GOOD = `export default {
  contractVersion: 1,
  name: "count",
  inputs: ["paste", "file", "url"],
  recordsSchema: "records.schema.json",
  async run(input, context) {
    const rules = JSON.parse(new TextDecoder().decode(await context.data("rules.json")));
    const text = input.kind === "paste" ? input.text : input.kind === "url" ? input.value : new TextDecoder().decode(input.bytes);
    return { status: "ok", message: "Counted.", records: [{ words: text.split(" ").length, factor: rules.factor }], downloads: [{ name: "a.bin", mediaType: "application/octet-stream", bytes: new Uint8Array([1, 2]) }] };
  },
};
`;

const SCHEMA = JSON.stringify({ type: "object", required: ["words"], properties: { words: { type: "integer" } } });

/** Runs `mizzen tool` and collects what it prints. */
async function cli(args: readonly string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["tool", ...args], { log: (m: string) => out.push(m), error: (m: string) => err.push(m) });
  return { code, out, err };
}

test("the good module passes with a file, a paste, and a url input", async () => {
  const root = site({
    "tool.ts": GOOD,
    "records.schema.json": SCHEMA,
    "in/a.txt": "one two three",
    "data/rules.json": '{ "factor": 2 }',
  });
  try {
    const report = await checkTool({
      root,
      module: "tool.ts",
      inputs: [
        { kind: "file", file: join(root, "in/a.txt") },
        { kind: "paste", file: join(root, "in/a.txt") },
        { kind: "url", file: join(root, "in/a.txt") },
      ],
      dataDir: join(root, "data"),
      network: false,
    });
    assert.deepEqual(report.diagnostics.filter((d) => d.severity === "error"), []);
    assert.equal(report.ok, true);
    assert.equal(report.runs.length, 3);
    assert.deepEqual(report.runs.map((r) => r.records), [1, 1, 1]);
    assert.match(formatToolCheck(report), /tool check passed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("with no input the module runs once with an empty input of its first kind", async () => {
  const root = site({ "tool.ts": GOOD.replace('"records.schema.json"', '"https://example.test/s.json"'), "data/rules.json": '{ "factor": 1 }' });
  try {
    const report = await checkTool({ root, module: "tool.ts", inputs: [], dataDir: join(root, "data"), network: false });
    assert.equal(report.ok, true, JSON.stringify(report.diagnostics));
    assert.deepEqual(report.runs.map((r) => r.input), ["empty paste"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a module without run, with an invalid result, a newer version, a bad record, or a slow run fails", async () => {
  const header = 'contractVersion: 1, name: "x", inputs: ["paste"]';
  const root = site({
    "norun.ts": `export default { ${header} };\n`,
    "badresult.ts": `export default { ${header}, run: async () => ({ status: "maybe", message: 1 }) };\n`,
    "newer.ts": `export default { contractVersion: 9, name: "x", inputs: ["paste"], run: async () => ({ status: "ok", message: "m", records: [] }) };\n`,
    "badrecord.ts": `export default { ${header}, recordsSchema: "r.json", run: async () => ({ status: "ok", message: "m", records: [{ words: "x" }] }) };\n`,
    "r.json": SCHEMA,
    "slow.ts": `export default { ${header}, run: (input, context) => new Promise(() => {}) };\n`,
    "throws.ts": `export default { ${header}, run: async () => { throw new Error("boom"); } };\n`,
    "named.ts": `export const tool = { ${header}, run: async () => ({ status: "no-data", message: "m", records: [] }) };\n`,
    "dom.ts": `export default { ${header}, run: async () => ({ status: "ok", message: document.title, records: [] }) };\n`,
    "load.ts": `throw new Error("no window");\nexport default {};\n`,
    "wrongkind.ts": `export default { contractVersion: 1, name: "x", inputs: ["url"], run: async () => ({ status: "ok", message: "m", records: [] }) };\n`,
    "in.txt": "hello",
  });
  const run = async (module: string, extra: { timeoutMs?: number; inputs?: boolean } = {}) =>
    checkTool({ root, module, inputs: extra.inputs ? [{ kind: "paste", file: join(root, "in.txt") }] : [], network: false, ...(extra.timeoutMs === undefined ? {} : { timeoutMs: extra.timeoutMs }) });
  try {
    const ids = async (module: string, extra?: { timeoutMs?: number; inputs?: boolean }) => [...new Set((await run(module, extra)).diagnostics.filter((d) => d.severity === "error").map((d) => d.id))];
    assert.deepEqual(await ids("norun.ts"), ["tool.check-exports"]);
    assert.deepEqual(await ids("badresult.ts"), ["tool.check-result"]);
    assert.deepEqual(await ids("newer.ts"), ["tool.check-version"]);
    assert.equal((await run("newer.ts")).contractVersion, 9);
    assert.deepEqual(await ids("badrecord.ts"), ["tool.check-records"]);
    assert.deepEqual(await ids("slow.ts", { timeoutMs: 50 }), ["tool.check-timeout"]);
    assert.deepEqual(await ids("throws.ts"), ["tool.check-run"]);
    assert.deepEqual(await ids("named.ts"), []);
    assert.deepEqual(await ids("dom.ts"), ["tool.not-pure"]);
    assert.deepEqual(await ids("load.ts"), ["tool.check-load"]);
    assert.deepEqual(await ids("wrongkind.ts", { inputs: true }), ["tool.check-input"]);
    assert.deepEqual(await ids("missing.ts"), ["tool.import-missing"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the CLI prints a text or JSON report and sets the exit code", async () => {
  const root = site({ "tool.ts": GOOD, "records.schema.json": SCHEMA, "data/rules.json": '{ "factor": 2 }', "in.txt": "a b", "bad.ts": 'export default {};\n' });
  try {
    const pass = await cli(["check", join(root, "tool.ts"), "--root", root, "--data", join(root, "data"), "--input", `paste=${join(root, "in.txt")}`]);
    assert.equal(pass.code, 0, pass.out.join("\n") + pass.err.join("\n"));
    assert.match(pass.out.join("\n"), /tool check passed/);
    const json = await cli(["check", join(root, "tool.ts"), "--root", root, "--data", join(root, "data"), "--format", "json"]);
    assert.equal((JSON.parse(json.out.join("\n")) as { ok: boolean }).ok, true);
    const bad = await cli(["check", join(root, "bad.ts"), "--root", root]);
    assert.equal(bad.code, 1);
    assert.match(bad.out.join("\n"), /tool check failed/);
    for (const args of [[], ["nope"], ["check"], ["check", "x.ts", "--input", "paste"], ["check", "x.ts", "--input", "blob=a"], ["check", "x.ts", "--timeout", "0"], ["check", "x.ts", "--format", "yaml"], ["check", "x.ts", "--bogus"], ["check", "a.ts", "b.ts"], ["check", "x.ts", "--data"]]) {
      assert.equal((await cli(args)).code, 2, JSON.stringify(args));
    }
    assert.equal((await cli(["--help"])).code, 0);
    assert.equal((await cli(["check", "--help"])).code, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
