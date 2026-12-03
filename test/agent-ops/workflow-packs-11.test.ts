// acc-029-workflow-packs-11: the CLI lists installed and explicitly configured local packs in stable order without contacting any external registry.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { main } from "../../src/cli/index.ts";
import { discoverWorkflowPacks } from "../../src/packs/workflow-discovery.ts";

const fixture = (name: string): string =>
  new URL(`../fixtures/workflow-packs/${name}`, import.meta.url).pathname;
const one = fixture("discovery/one");
const two = fixture("discovery/two");

/** Runs the CLI and captures stdout, stderr, and the exit code. */
async function cli(args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await main(args, {
    log: (message: string) => void (out += `${message}\n`),
    error: (message: string) => void (err += `${message}\n`),
    write: (text: string) => void (out += text),
  });
  return { code, out, err };
}

test("discovery reads two local folders in stable id order without a registry", async () => {
  const fromOne = await discoverWorkflowPacks({ dirs: [one, two], builtins: false });
  const fromTwo = await discoverWorkflowPacks({ dirs: [two, one], builtins: false });
  assert.deepEqual(fromOne.problems, []);
  assert.deepEqual(
    fromOne.packs.map((pack) => [pack.manifest.id, pack.manifest.packVersion, pack.source]),
    [
      ["acme/alpha", "0.1.0", "local"],
      ["acme/zeta", "0.2.0", "local"],
    ],
  );
  assert.deepEqual(
    fromTwo.packs.map((pack) => pack.manifest.id),
    fromOne.packs.map((pack) => pack.manifest.id),
  );

  const all = await discoverWorkflowPacks({ dirs: [one, two] });
  assert.deepEqual(
    all.packs.map((pack) => pack.manifest.id),
    ["acme/alpha", "acme/zeta", "api-change", "docs-migration", "incident-docs", "release-prep"],
  );
});

test("an invalid local manifest is reported with its file and location", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workflow-packs-"));
  try {
    writeFileSync(join(dir, "invalid.json"), readFileSync(fixture("custom/invalid.json")));
    const result = await discoverWorkflowPacks({ dirs: [dir], builtins: false });
    assert.deepEqual(result.packs, []);
    assert.deepEqual(result.problems.map((problem) => problem.path), ["/steps/1/retry"]);
    assert.ok(result.problems[0]?.message.includes("invalid.json"));

    const listed = await cli(["workflow", "list", "--dir", dir]);
    assert.equal(listed.code, 1);
    assert.ok(listed.err.includes("/steps/1/retry"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI lists local packs in stable order", async () => {
  const listed = await cli(["workflow", "list", "--dir", two, "--dir", one]);
  assert.equal(listed.code, 0);
  assert.deepEqual(listed.err, "");
  const lines = listed.out.trimEnd().split("\n");
  assert.deepEqual(lines.slice(0, 2), [
    `acme/alpha@0.1.0\tlocal\t${two}`,
    `acme/zeta@0.2.0\tlocal\t${one}`,
  ]);
  assert.ok(lines.includes("api-change@1.0.0\tbuiltin\tbuiltin"));

  const json = await cli(["workflow", "list", "--dir", two, "--dir", one, "--json"]);
  assert.equal(json.code, 0);
  const parsed = JSON.parse(json.out) as { packs: { manifest: { id: string } }[] };
  assert.deepEqual(parsed.packs.slice(0, 2).map((pack) => pack.manifest.id), ["acme/alpha", "acme/zeta"]);
});

test("the CLI verifies a manifest and its reviewed lock", async () => {
  const ok = await cli([
    "workflow",
    "verify",
    fixture("custom/manifest.json"),
    "--lock",
    fixture("custom/manifest.lock.json"),
  ]);
  assert.equal(ok.code, 0);
  assert.equal(ok.out, "acme/onboarding@0.1.0: ok\n");

  const invalid = await cli(["workflow", "verify", fixture("custom/invalid.json")]);
  assert.equal(invalid.code, 1);
  assert.ok(invalid.err.includes("/steps/1/retry"));

  const unlocked = await cli([
    "workflow",
    "verify",
    fixture("custom/manifest.json"),
    "--lock",
    fixture("manifest.lock.json"),
  ]);
  assert.equal(unlocked.code, 1);
  assert.ok(unlocked.err.includes("/pack/id"));
});

test("the CLI runs a pack from a caller-supplied steps file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workflow-run-"));
  try {
    const parameters = join(dir, "parameters.json");
    const steps = join(dir, "steps.json");
    const checks = join(dir, "checks.json");
    writeFileSync(parameters, JSON.stringify({ topic: "first-deploy", outline: "docs/onboarding.md" }));
    writeFileSync(
      steps,
      JSON.stringify({
        outline: { outputs: { "topic-outline": "outline:onboarding" }, evidence: ["source-span:docs/onboarding.md:1-12"] },
        draft: {
          outputs: { "draft-proposal": "draft:onboarding" },
          evidence: ["source-span:docs/onboarding.md:1-12", "diff:onboarding"],
        },
      }),
    );
    writeFileSync(checks, JSON.stringify({ outline: "passed", "docs-check": "passed" }));

    const result = await cli([
      "workflow",
      "run",
      fixture("custom/manifest.json"),
      "--lock",
      fixture("custom/manifest.lock.json"),
      "--parameters",
      parameters,
      "--steps",
      steps,
      "--checks",
      checks,
      "--snapshot",
      "3".repeat(64),
      "--key",
      "cli-custom-run",
      "--root",
      dir,
    ]);
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out.split("\n")[0], "status: success");
    assert.ok(result.out.includes("output: draft-proposal draft:onboarding"));
    const record = join(dir, ".mizzen", "agent", "workflow");
    const files = readdirSync(record);
    assert.equal(files.length, 1);
    const saved = readFileSync(join(record, files[0]!), "utf8");
    assert.ok(saved.includes('"draft"'));
    assert.ok(saved.includes("draft:onboarding"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
