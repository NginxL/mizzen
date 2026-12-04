// acc-030-agent-handoff-proof: the compiled package builds the checked-in public proof bytes from the fixture trace,
// withholds the staff-only check, page, and private diff, and lets a fresh consumer verify and replay the handoff with
// no prior process state. The package is compiled into a temporary folder, so this exercises what a consumer installs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { AgentHandoffAccess } from "../../src/contracts/agent-handoff.ts";
import type { TraceDocument } from "../../src/contracts/trace.ts";
import type * as HandoffModule from "../../src/trace/handoff-proof.ts";
import type * as ParseModule from "../../src/trace/parse.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/agent-handoff-proof/", import.meta.url));

interface Expected {
  readonly access: readonly AgentHandoffAccess[];
  readonly cases: readonly { readonly id: string; readonly audience: readonly string[] }[];
}

let compiled: string;
let project: string;
let handoff: typeof HandoffModule;
let parse: typeof ParseModule;
let version: number;

/** Reads one checked-in fixture from the copied project. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as T;
}

/** Builds the proof of one named case with the compiled module. */
function proofOf(id: string): NonNullable<ReturnType<typeof handoff.buildAgentHandoffProof>["proof"]> {
  const expected = fixture<Expected>("expected.json");
  const entry = expected.cases.find((candidate) => candidate.id === id);
  assert.ok(entry, id);
  const result = handoff.buildAgentHandoffProof({
    version: 1,
    trace: fixture<TraceDocument>("trace.json"),
    access: expected.access,
    audience: entry.audience,
  });
  assert.deepEqual(result.problems, [], id);
  assert.ok(result.proof, id);
  return result.proof;
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "agent-handoff-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  // `parseTrace` reads schema/trace.schema.json at import time, so the built module needs the package's schema folder.
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  project = join(compiled, "project");
  cpSync(DIR, project, { recursive: true });
  handoff = (await import(pathToFileURL(join(compiled, "dist", "trace", "handoff-proof.js")).href)) as typeof HandoffModule;
  parse = (await import(pathToFileURL(join(compiled, "dist", "trace", "parse.js")).href)) as typeof ParseModule;
  const contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as {
    AGENT_HANDOFF_VERSION: number;
  };
  version = contracts.AGENT_HANDOFF_VERSION;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("the installed package builds the checked-in public proof bytes", () => {
  assert.equal(version, 1);
  const proof = proofOf("public");
  assert.equal(proof.version, version);
  assert.equal(proof.format, "mizzen-agent-handoff-proof");
  assert.equal(proof.withheld, 3);
  assert.deepEqual(proof.change.map((receipt) => receipt.reference), ["upgrade.proof.json"]);
  assert.deepEqual(proof.evidence, ["checks/upgrade.txt", "packs/upgrade.json", "upgrade.proof.json"]);
  assert.equal(handoff.agentHandoffProofJson(proof), readFileSync(join(project, "proof.json"), "utf8"));
  assert.equal(parse.parseTrace(proof.trace).problems.length, 0);
  assert.notEqual(proof.trace.id, proof.sourceTrace);
});

test("a fresh consumer verifies and replays the handoff offline, and restricted values are absent", () => {
  const value = fixture<unknown>("proof.json");
  const verified = handoff.verifyAgentHandoffProof(value);
  assert.deepEqual(verified.problems, []);
  assert.equal(verified.ok, true);
  assert.equal(verified.snapshot, proofOf("public").snapshot);

  const replay = handoff.replayAgentHandoffProof(value);
  assert.equal(replay.verification.ok, true);
  assert.equal(replay.replay?.ok, true);
  assert.equal(replay.replay?.events, 6);

  const text = readFileSync(join(project, "proof.json"), "utf8");
  for (const secret of ["checks/staff-links.txt", "docs/internal/upgrade.md", "diffs/internal-upgrade.diff", "chainOfThought", "/Users/"]) {
    assert.equal(text.includes(secret), false, `${secret} is absent from the public proof`);
  }
  assert.equal(text.includes("private"), false, "no private visibility value is published");
});

test("a proof that drops a check or changes a byte fails verification and is not replayed", () => {
  const value = fixture<Record<string, unknown>>("proof.json");
  const dropped = JSON.parse(JSON.stringify(value)) as { checks: unknown[] };
  dropped.checks.pop();
  const verified = handoff.verifyAgentHandoffProof(dropped);
  assert.equal(verified.ok, false);
  assert.equal(verified.proof, undefined);
  assert.ok(verified.problems.some((problem) => problem.code === "agent-handoff.summary"));
  assert.equal(handoff.replayAgentHandoffProof(dropped).replay, undefined);

  const edited = JSON.parse(JSON.stringify(value)) as { digest: string };
  edited.digest = "0".repeat(64);
  assert.equal(handoff.verifyAgentHandoffProof(edited).ok, false);
});

test("the installed package refuses a trace that names a local path", () => {
  const result = handoff.buildAgentHandoffProof({
    version: 1,
    trace: fixture<TraceDocument>("unsafe-trace.json"),
  });
  assert.equal(result.proof, undefined);
  assert.deepEqual(result.problems.map((problem) => problem.code), ["agent-handoff.trace"]);
  assert.equal(result.problems[0]?.message.includes("/Users/armin"), false);
});

test("the installed package gives the same bytes for the same input twice", () => {
  assert.equal(handoff.agentHandoffProofJson(proofOf("staff")), handoff.agentHandoffProofJson(proofOf("staff")));
});
