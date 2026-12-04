/**
 * The Agent Handoff Proof implementation: projection, public and staff filtering, determinism, every diagnostic, digest
 * tampering, summary claims the trace does not carry, and offline replay. The checked-in `proof.json` is the exact
 * bytes the public fixture case must produce.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { AgentHandoffAccess, AgentHandoffInput, AgentHandoffProblem, AgentHandoffProof } from "../src/contracts/agent-handoff.ts";
import type { TraceDocument } from "../src/contracts/trace.ts";
import { canonicalJson } from "../src/data/canonical.ts";
import {
  agentHandoffProofJson,
  buildAgentHandoffProof,
  replayAgentHandoffProof,
  verifyAgentHandoffProof,
} from "../src/trace/handoff-proof.ts";
import { parseTrace } from "../src/trace/parse.ts";
import { inputHashOf } from "../src/trace/safe.ts";
import { traceFixture } from "./trace-fixture.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/agent-handoff-proof/", import.meta.url));

interface Case {
  readonly id: string;
  readonly audience: readonly string[];
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly access: readonly AgentHandoffAccess[];
  readonly cases: readonly Case[];
};

/** One input the fixture names by id. */
function inputOf(id: string): AgentHandoffInput {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === id);
  assert.ok(entry !== undefined, id);
  return {
    version: 1,
    trace: JSON.parse(readFileSync(join(DIR, "trace.json"), "utf8")) as TraceDocument,
    access: EXPECTED.access,
    audience: entry.audience,
  };
}

/** One built proof, requiring the input to pass. */
function proofOf(id: string): AgentHandoffProof {
  const result = buildAgentHandoffProof(inputOf(id));
  assert.deepEqual(result.problems, [], id);
  assert.ok(result.proof, id);
  return result.proof;
}

/** The stable codes of a problem list. */
function codes(problems: readonly AgentHandoffProblem[]): readonly string[] {
  return problems.map((problem) => problem.code);
}

/** A deep plain copy of one proof, so a test can tamper with it. */
function copy(proof: AgentHandoffProof): Record<string, unknown> {
  return JSON.parse(JSON.stringify(proof)) as Record<string, unknown>;
}

test("the public proof is the checked-in bytes and carries exactly the fixture's summary", () => {
  const proof = proofOf("public");
  assert.equal(proof.version, 1);
  assert.equal(proof.format, "mizzen-agent-handoff-proof");
  assert.equal(proof.snapshot, "b57c9a8375ec215bec29b2ea7e96c0b7b5dffc36812812d8ccce77794a49d1ea");
  assert.equal(proof.state, "ok");
  assert.equal(proof.withheld, 3);
  assert.deepEqual(proof.change.map((receipt) => receipt.reference), ["upgrade.proof.json"]);
  assert.deepEqual(proof.evidence, ["checks/upgrade.txt", "packs/upgrade.json", "upgrade.proof.json"]);
  assert.deepEqual(proof.checks.map((check) => check.sequence), [3, 4]);
  assert.deepEqual(proof.remaining.map((item) => [item.sequence, item.status]), [[4, "failed"]]);
  assert.equal(agentHandoffProofJson(proof), readFileSync(join(DIR, "proof.json"), "utf8"));
  assert.match(agentHandoffProofJson(proof), /\n$/u);
  assert.equal(agentHandoffProofJson(proof).endsWith("\n\n"), false);
});

test("the filtered trace is valid, has its own id, and keeps the source trace id", () => {
  const proof = proofOf("public");
  const source = parseTrace(inputOf("public").trace).trace;
  assert.ok(source);
  assert.notEqual(proof.trace.id, proof.sourceTrace);
  assert.equal(proof.sourceTrace, source.id);
  const reparsed = parseTrace(proof.trace);
  assert.deepEqual(reparsed.problems, []);
  assert.equal(reparsed.trace?.id, proof.trace.id);
  assert.deepEqual(proof.trace.receipts.map((receipt) => receipt.reference), [
    "packs/upgrade.json",
    "upgrade.proof.json",
    "checks/upgrade.txt",
  ]);
  assert.equal(proof.trace.events[4]?.result, null);
  assert.equal(proof.trace.events[4]?.file, undefined);
});

test("the staff reader sees the staff check and file but still never the private diff", () => {
  const staff = proofOf("staff");
  assert.equal(staff.withheld, 1);
  assert.deepEqual(staff.audience, ["staff"]);
  assert.deepEqual(staff.evidence, [
    "checks/staff-links.txt",
    "checks/upgrade.txt",
    "packs/upgrade.json",
    "upgrade.proof.json",
  ]);
  assert.equal(staff.checks.find((check) => check.sequence === 4)?.result, "checks/staff-links.txt");
  assert.equal(staff.trace.events[4]?.file, "docs/internal/upgrade.md");
  assert.equal(agentHandoffProofJson(staff).includes("diffs/internal-upgrade.diff"), false);
});

test("a restricted result, file, and link are dropped without dropping the event", () => {
  const trace = traceFixture();
  const hidden = [
    inputHashOf("pack body"),
    "pack/install.json",
    "install.proof.json",
    "docs/install.md",
    "2".repeat(64),
    "3".repeat(64),
    "4".repeat(64),
  ];
  const access: AgentHandoffAccess[] = hidden.map((reference) => ({ reference, visibility: "private" }));
  const result = buildAgentHandoffProof({ version: 1, trace, access });
  assert.deepEqual(result.problems, []);
  assert.ok(result.proof);
  const events = result.proof.trace.events;
  assert.equal(events.length, trace.events.length);
  assert.equal(events[0]?.links, undefined, "the only link was restricted");
  assert.deepEqual(
    Object.keys(events[2]?.links ?? {}),
    ["span"],
    "the public span survives while the restricted patch, transaction, and diff go",
  );
  assert.equal(events[2]?.result, null);
  assert.equal(events[3]?.result, null);
  assert.equal(events[3]?.file, undefined);
  assert.deepEqual(result.proof.trace.receipts, []);
  assert.equal(result.proof.withheld, 12);
  assert.deepEqual(result.proof.evidence, []);
  assert.equal(result.proof.change.length, 0);
});

test("the build refuses a malformed input with one positioned problem per fault", () => {
  const trace = inputOf("public").trace;
  const cases: readonly [string, unknown, string][] = [
    ["not an object", 1, "agent-handoff.version"],
    [
      "wrong version",
      { version: 2, trace },
      "agent-handoff.version",
    ],
    [
      "unknown key",
      { version: 1, trace, prompt: "chain of thought" },
      "agent-handoff.unknown-key",
    ],
    [
      "access is not a list",
      { version: 1, trace, access: {} },
      "agent-handoff.access",
    ],
    [
      "access entry is not an object",
      { version: 1, trace, access: ["public"] },
      "agent-handoff.access",
    ],
    [
      "access entry has an unknown key",
      { version: 1, trace, access: [{ reference: "a.txt", visibility: "public", audience: [] }] },
      "agent-handoff.unknown-key",
    ],
    [
      "access entry has no reference",
      { version: 1, trace, access: [{ visibility: "public" }] },
      "agent-handoff.access",
    ],
    [
      "access entry has a local path",
      { version: 1, trace, access: [{ reference: "/Users/armin/secret", visibility: "public" }] },
      "agent-handoff.access",
    ],
    [
      "access entry has no visibility",
      { version: 1, trace, access: [{ reference: "a.txt" }] },
      "agent-handoff.visibility",
    ],
    [
      "access entry has an unknown visibility",
      { version: 1, trace, access: [{ reference: "a.txt", visibility: "team" }] },
      "agent-handoff.visibility",
    ],
    [
      "access entry repeats a reference",
      {
        version: 1,
        trace,
        access: [
          { reference: "a.txt", visibility: "public" },
          { reference: "a.txt", visibility: "private" },
        ],
      },
      "agent-handoff.duplicate-access",
    ],
    [
      "audience is not a list",
      { version: 1, trace, audience: "staff" },
      "agent-handoff.audience",
    ],
    [
      "audience names an empty value",
      { version: 1, trace, audience: [""] },
      "agent-handoff.audience",
    ],
  ];
  for (const [name, input, code] of cases) {
    const result = buildAgentHandoffProof(input as AgentHandoffInput);
    assert.equal(result.proof, undefined, name);
    assert.ok(codes(result.problems).includes(code), `${name}: ${codes(result.problems).join(",")}`);
  }
});

test("a trace that does not parse is refused at the trace path and keeps the trace code", () => {
  const unsafe = JSON.parse(readFileSync(join(DIR, "unsafe-trace.json"), "utf8")) as TraceDocument;
  const result = buildAgentHandoffProof({ version: 1, trace: unsafe });
  assert.equal(result.proof, undefined);
  assert.deepEqual(codes(result.problems), ["agent-handoff.trace"]);
  assert.equal(result.problems[0]?.path.startsWith("/trace/events/0/result"), true);
  assert.match(result.problems[0]?.message ?? "", /^trace\.(?:reference|path): /u);
  assert.equal(result.problems[0]?.message.includes("/Users/armin"), false);
});

test("problems come back in path order, whatever the input order", () => {
  const trace = inputOf("public").trace;
  const access = [
    { reference: "/abs/one", visibility: "public" },
    { reference: "a.txt", visibility: "public" },
    { reference: "a.txt", visibility: "public" },
    { reference: "b.txt" },
  ];
  const result = buildAgentHandoffProof({ version: 1, trace, access: access as unknown as readonly AgentHandoffAccess[] });
  const paths = result.problems.map((problem) => problem.path);
  assert.ok(paths.length >= 3);
  assert.deepEqual(paths, [...paths].sort());
});

test("the same input in another access order and with a repeated audience gives the same bytes", () => {
  const first = inputOf("staff");
  const second: AgentHandoffInput = {
    ...first,
    access: [...(first.access ?? [])].reverse(),
    audience: ["staff", "staff"],
  };
  assert.equal(agentHandoffProofJson(proofOf("staff")), agentHandoffProofJson(buildAgentHandoffProof(second).proof!));
});

test("the checked-in proof verifies and replays offline", () => {
  const value = JSON.parse(readFileSync(join(DIR, "proof.json"), "utf8"));
  const verified = verifyAgentHandoffProof(value);
  assert.deepEqual(verified.problems, []);
  assert.equal(verified.ok, true);
  assert.equal(verified.snapshot, "b57c9a8375ec215bec29b2ea7e96c0b7b5dffc36812812d8ccce77794a49d1ea");
  assert.ok(verified.proof);
  assert.equal(verified.digest, verified.proof.digest);

  const replay = replayAgentHandoffProof(value);
  assert.equal(replay.verification.ok, true);
  assert.equal(replay.replay?.ok, true);
  assert.equal(replay.replay?.events, 6);
  assert.equal(replay.replay?.snapshot, verified.snapshot);

  const wrong = replayAgentHandoffProof(value, { snapshot: "f".repeat(64) });
  assert.equal(wrong.verification.ok, false);
  assert.equal(wrong.replay, undefined);
  assert.ok(codes(wrong.verification.problems).includes("agent-handoff.snapshot"));
});

test("a tampered digest, trace, or summary fails verification and is not replayed", () => {
  const proof = copy(proofOf("public"));

  const digest = copy(proofOf("public"));
  digest.digest = "0".repeat(64);
  const digestCheck = verifyAgentHandoffProof(digest);
  assert.equal(digestCheck.ok, false);
  assert.equal(digestCheck.proof, undefined);
  assert.deepEqual(codes(digestCheck.problems), ["agent-handoff.digest"]);
  assert.equal(replayAgentHandoffProof(digest).replay, undefined);

  const badDigest = copy(proofOf("public"));
  badDigest.digest = "not-a-hash";
  assert.deepEqual(codes(verifyAgentHandoffProof(badDigest).problems), ["agent-handoff.digest"]);

  const event = proof.trace as { events: { inputHash: string }[] };
  event.events[2]!.inputHash = "0".repeat(64);
  const traceCheck = verifyAgentHandoffProof(proof);
  assert.equal(traceCheck.ok, false);
  assert.deepEqual([...codes(traceCheck.problems)].sort(), ["agent-handoff.trace"]);

  const dropped = copy(proofOf("public"));
  (dropped.checks as unknown[]).pop();
  assert.deepEqual([...codes(verifyAgentHandoffProof(dropped).problems)].sort(), ["agent-handoff.digest", "agent-handoff.summary"]);

  const claimed = copy(proofOf("public"));
  (claimed.evidence as string[]).push("checks/not-in-the-trace.txt");
  assert.deepEqual([...codes(verifyAgentHandoffProof(claimed).problems)].sort(), ["agent-handoff.digest", "agent-handoff.summary"]);
});

test("verification refuses unknown keys, a wrong version, format, or shape", () => {
  assert.deepEqual(codes(verifyAgentHandoffProof(null).problems), ["agent-handoff.version"]);

  const extra = copy(proofOf("public"));
  extra.chainOfThought = "private reasoning";
  assert.ok(codes(verifyAgentHandoffProof(extra).problems).includes("agent-handoff.unknown-key"));

  const versioned = copy(proofOf("public"));
  versioned.version = 2;
  assert.ok(codes(verifyAgentHandoffProof(versioned).problems).includes("agent-handoff.version"));

  const formatted = copy(proofOf("public"));
  formatted.format = "mizzen-trace";
  assert.ok(codes(verifyAgentHandoffProof(formatted).problems).includes("agent-handoff.format"));

  const checkExtra = copy(proofOf("public"));
  (checkExtra.checks as Record<string, unknown>[])[0]!.reasoning = "why I ran it";
  assert.ok(codes(verifyAgentHandoffProof(checkExtra).problems).includes("agent-handoff.unknown-key"));

  const remainingExtra = copy(proofOf("public"));
  (remainingExtra.remaining as Record<string, unknown>[])[0]!.thinking = "private";
  assert.ok(codes(verifyAgentHandoffProof(remainingExtra).problems).includes("agent-handoff.unknown-key"));

  const changeExtra = copy(proofOf("public"));
  (changeExtra.change as Record<string, unknown>[])[0]!.token = "secret";
  assert.ok(codes(verifyAgentHandoffProof(changeExtra).problems).includes("agent-handoff.unknown-key"));

  const noTrace = copy(proofOf("public"));
  delete noTrace.trace;
  assert.ok(codes(verifyAgentHandoffProof(noTrace).problems).includes("agent-handoff.trace"));
});

test("every summary field must agree with the trace", () => {
  const cases: readonly [string, (value: Record<string, unknown>) => void, string][] = [
    ["a different task", (value) => { (value.task as Record<string, unknown>).goal = "Another task"; }, "/task"],
    ["a different state", (value) => { value.state = "failed"; }, "/state"],
    ["an invented source trace", (value) => { value.sourceTrace = "nope"; }, "/sourceTrace"],
    ["an unsorted audience", (value) => { value.audience = ["staff", "beta"]; }, "/audience"],
    ["an audience that is not a list", (value) => { value.audience = "staff"; }, "/audience"],
    ["a negative withheld count", (value) => { value.withheld = -1; }, "/withheld"],
    ["a fractional withheld count", (value) => { value.withheld = 1.5; }, "/withheld"],
    ["a different snapshot", (value) => { value.snapshot = "0".repeat(64); }, "/snapshot"],
    ["a different change", (value) => { (value.change as unknown[]).length = 0; }, "/change"],
    ["a different remaining list", (value) => { (value.remaining as unknown[]).length = 0; }, "/remaining"],
  ];
  for (const [name, change, path] of cases) {
    const value = copy(proofOf("public"));
    change(value);
    const verified = verifyAgentHandoffProof(value);
    assert.equal(verified.ok, false, name);
    assert.ok(verified.problems.some((problem) => problem.path === path), `${name}: ${JSON.stringify(verified.problems)}`);
  }
});
