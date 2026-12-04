// acc-030-change-conformance-2: the runner executes every declared case, sorts by id, copies no fixture content,
// and reports an absent fixture, an unknown check, a malformed fixture, and a wrong outcome as failures.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChangeConformanceManifest } from "../src/contracts/verification.ts";
import { parseArgs } from "../src/cli/index.ts";
import {
  conformanceCommand,
  formatChangeConformanceJson,
  formatChangeConformanceMarkdown,
  parseChangeConformanceManifest,
  runChangeConformance,
} from "../src/verification/conformance.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/change-conformance/", import.meta.url));

/** Reads one checked-in fixture as text. */
function text(name: string): string {
  return readFileSync(join(DIR, name), "utf8");
}

/** Reads the checked-in manifest through its parser. */
function manifest(): ChangeConformanceManifest {
  const parsed = parseChangeConformanceManifest(JSON.parse(text("change-conformance.json")) as unknown);
  assert.deepEqual(parsed.problems, []);
  assert.ok(parsed.manifest !== undefined);
  return parsed.manifest;
}

/** Every fixture the manifest names, keyed by its path. */
function fixtures(value: ChangeConformanceManifest): Map<string, string> {
  return new Map(value.cases.map((entry) => [entry.fixture, text(entry.fixture)]));
}

/** A capture sink for the command's two streams. */
function capture(): { readonly out: string[]; readonly errors: string[]; readonly io: { write: (text: string) => void; error: (message: string) => void } } {
  const out: string[] = [];
  const errors: string[] = [];
  return { out, errors, io: { write: (value) => out.push(value), error: (value) => errors.push(value) } };
}

test("#1610 the checked-in manifest passes every declared case in id order", () => {
  const report = runChangeConformance(manifest(), fixtures(manifest()));
  assert.equal(report.version, 1);
  assert.equal(report.passed, true);
  assert.deepEqual(report.cases.map((entry) => entry.id), [
    "invalid-envelope",
    "restricted-bundle",
    "tampered-envelope",
    "valid-envelope",
    "version-mismatch",
  ]);
  assert.ok(report.cases.every((entry) => entry.status === "passed"));
  assert.deepEqual(report.cases[0]?.codes, ["change-envelope.missing-base"]);
});

test("#1610 the JSON report is canonical with one LF and the Markdown report carries every id", () => {
  const report = runChangeConformance(manifest(), fixtures(manifest()));
  const json = formatChangeConformanceJson(report);
  assert.ok(json.endsWith("\n") && !json.endsWith("\n\n"));
  assert.deepEqual(JSON.parse(json), report);
  const markdown = formatChangeConformanceMarkdown(report);
  for (const entry of report.cases) assert.ok(markdown.includes(`| ${entry.id} |`), `${entry.id} has a row`);
  assert.match(markdown, /Result: pass/u);
  assert.match(markdown, /Version: 1/u);
  assert.equal(markdown.includes("<!doctype html>"), false, "restricted content stays out of the report");
});

test("#1610 a missing fixture fails instead of passing silently", () => {
  const value = manifest();
  const without = new Map(fixtures(value));
  without.delete("valid-envelope.json");
  const report = runChangeConformance(value, without);
  assert.equal(report.passed, false);
  const result = report.cases.find((entry) => entry.id === "valid-envelope")!;
  assert.equal(result.status, "missing");
  assert.deepEqual(result.codes, []);
  assert.equal(result.problems[0]?.code, "change-conformance.missing");
});

test("#1610 an unknown kind or expectation is unexecuted and fails", () => {
  const value: ChangeConformanceManifest = {
    version: 1,
    cases: [
      { id: "future-kind", kind: "receipt", expectation: "valid", fixture: "valid-envelope.json" },
      { id: "future-expectation", kind: "envelope", expectation: "fresh", fixture: "valid-envelope.json" },
    ],
  };
  const fixturesByName = new Map([["valid-envelope.json", text("valid-envelope.json")]]);
  const report = runChangeConformance(value, fixturesByName);
  assert.equal(report.passed, false);
  assert.deepEqual(report.cases.map((entry) => entry.status), ["unexecuted", "unexecuted"]);
  for (const entry of report.cases) assert.equal(entry.problems[0]?.code, "change-conformance.unexecuted");
});

test("#1610 malformed fixtures, wrong outcomes, and missing codes are failures", () => {
  const value: ChangeConformanceManifest = {
    version: 1,
    cases: [
      { id: "bad-json", kind: "envelope", expectation: "valid", fixture: "bad.json" },
      { id: "wrong-outcome", kind: "envelope", expectation: "invalid", fixture: "valid.json" },
      { id: "missing-code", kind: "envelope", expectation: "invalid", fixture: "invalid.json", codes: ["change-envelope.id"] },
      { id: "bad-bundle", kind: "bundle", expectation: "valid", fixture: "bad-bundle.json" },
      { id: "bad-files", kind: "bundle", expectation: "valid", fixture: "bad-files.json" },
    ],
  };
  const fixturesByName = new Map([
    ["bad.json", "not json"],
    ["valid.json", text("valid-envelope.json")],
    ["invalid.json", text("invalid-envelope.json")],
    ["bad-bundle.json", JSON.stringify({ files: {} })],
    ["bad-files.json", JSON.stringify({ document: {}, files: { "graph.json": 7 } })],
  ]);
  const report = runChangeConformance(value, fixturesByName);
  assert.equal(report.passed, false);
  assert.deepEqual(report.cases.map((entry) => entry.status), ["failed", "failed", "failed", "failed", "failed"]);
  const result = (id: string) => report.cases.find((entry) => entry.id === id)!;
  assert.equal(result("bad-json").problems[0]?.code, "change-conformance.invalid-fixture");
  assert.equal(result("wrong-outcome").problems.at(-1)?.code, "change-conformance.mismatch");
  assert.match(result("missing-code").problems.at(-1)?.message ?? "", /does not report every code/u);
  assert.equal(result("bad-bundle").problems[0]?.code, "change-conformance.invalid-fixture");
  assert.equal(result("bad-files").problems[0]?.code, "change-conformance.invalid-fixture");
});

test("#1610 a visibility expectation on an envelope fails instead of passing", () => {
  const value: ChangeConformanceManifest = {
    version: 1,
    cases: [{ id: "not-a-bundle", kind: "envelope", expectation: "visibility-restricted", fixture: "valid-envelope.json" }],
  };
  const report = runChangeConformance(value, new Map([["valid-envelope.json", text("valid-envelope.json")]]));
  assert.equal(report.passed, false);
  assert.equal(report.cases[0]?.status, "failed");
});

test("#1610 the manifest parser refuses a duplicate id and a future version with stable codes", () => {
  const duplicate = {
    version: 1,
    cases: [
      { id: "same", kind: "envelope", expectation: "valid", fixture: "a.json" },
      { id: "same", kind: "envelope", expectation: "valid", fixture: "b.json" },
    ],
  };
  assert.deepEqual(parseChangeConformanceManifest(duplicate).problems.map((entry) => entry.code), ["change-conformance.duplicate-id"]);
  assert.deepEqual(
    parseChangeConformanceManifest({ version: 2, cases: [] }).problems.map((entry) => entry.code).sort(),
    ["change-conformance.invalid-manifest", "change-conformance.version"],
  );
  assert.deepEqual(
    parseChangeConformanceManifest({ version: 1 }).problems.map((entry) => entry.code),
    ["change-conformance.missing"],
  );
  assert.deepEqual(
    parseChangeConformanceManifest({ version: 1, cases: [], extra: true }).problems.map((entry) => entry.code).sort(),
    ["change-conformance.invalid-manifest", "change-conformance.unknown-key"],
  );
});

test("#1610 the command prints both formats and returns 0", async () => {
  const json = capture();
  assert.equal(await conformanceCommand({ manifest: join(DIR, "change-conformance.json"), format: "json" }, json.io), 0);
  assert.equal(json.errors.length, 0);
  assert.equal((JSON.parse(json.out[0]!) as { passed: boolean }).passed, true);
  const markdown = capture();
  assert.equal(await conformanceCommand({ manifest: join(DIR, "change-conformance.json"), format: "markdown" }, markdown.io), 0);
  assert.match(markdown.out[0] ?? "", /Result: pass/u);
});

test("#1610 the command returns 1 for a failed case and 2 for an unusable manifest", async () => {
  const root = mkdtempSync(join(tmpdir(), "conformance-command-"));
  try {
    const missing = join(root, "change-conformance.json");
    writeFileSync(missing, JSON.stringify({ version: 1, cases: [{ id: "gone", kind: "envelope", expectation: "valid", fixture: "gone.json" }] }));
    const failed = capture();
    assert.equal(await conformanceCommand({ manifest: missing, format: "json" }, failed.io), 1);
    assert.equal((JSON.parse(failed.out[0]!) as { passed: boolean }).passed, false);

    const broken = join(root, "broken.json");
    writeFileSync(broken, "not json");
    const unreadable = capture();
    assert.equal(await conformanceCommand({ manifest: broken, format: "json" }, unreadable.io), 2);
    assert.match(unreadable.errors[0] ?? "", /not valid JSON/u);

    const absent = capture();
    assert.equal(await conformanceCommand({ manifest: join(root, "absent.json"), format: "json" }, absent.io), 2);
    assert.match(absent.errors[0] ?? "", /cannot read/u);

    const invalid = capture();
    writeFileSync(broken, JSON.stringify({ version: 2, cases: [] }));
    assert.equal(await conformanceCommand({ manifest: broken, format: "json" }, invalid.io), 2);
    assert.match(invalid.errors[0] ?? "", /change-conformance\.version/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("#1610 parseArgs names the manifest and rejects a bad format, unknown option, or extra argument", () => {
  assert.deepEqual(parseArgs(["conformance", "a.json"]), {
    options: { command: "conformance", manifest: "a.json", format: "markdown" },
  });
  assert.deepEqual(parseArgs(["conformance", "a.json", "--format", "json"]), {
    options: { command: "conformance", manifest: "a.json", format: "json" },
  });
  for (const args of [
    ["conformance"],
    ["conformance", "a.json", "--format", "text"],
    ["conformance", "a.json", "--wat"],
    ["conformance", "a.json", "b.json"],
  ]) {
    assert.ok("error" in parseArgs(args), `${args.join(" ")} is a usage error`);
  }
  assert.deepEqual(parseArgs(["conformance", "--help"]), { help: true });
});
