// acc-030-change-proof-card contract: the checked-in inputs are a valid envelope plus a version 2 receipt, the
// expected cases name the status and codes each artifact gives, and the canonical JSON and SVG follow the public
// shape. The private page in the scope proves the public filter runs; the card files never carry it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChangeProofCard } from "../src/contracts/change-proof-card.ts";
import type { ChangeEnvelope } from "../src/contracts/edit-transaction.ts";
import type { VerificationProof } from "../src/contracts/verification.ts";
import { CHANGE_PROOF_CARD_VERSION } from "../src/contracts/version.ts";
import { canonicalJson } from "../src/data/lock.ts";
import { readXml } from "../src/social/xml.ts";
import { proofHashMatches } from "../src/verification/proof.ts";
import { parseChangeEnvelope } from "../src/verified-change/envelope.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/change-proof-card/", import.meta.url));

interface Case {
  readonly id: string;
  readonly input: string;
  readonly status: ChangeProofCard["verification"]["status"];
  readonly codes: readonly string[];
  readonly publication: readonly string[];
  readonly card?: string;
  readonly svg?: string;
}

interface Input {
  readonly envelope: unknown;
  readonly receipt: VerificationProof;
  readonly link: string;
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly Case[];
};

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** Parses one input's envelope, requiring it to be valid. */
function envelope(input: Input): ChangeEnvelope {
  const parsed = parseChangeEnvelope(input.envelope);
  assert.deepEqual(parsed.problems, []);
  assert.ok(parsed.envelope);
  return parsed.envelope;
}

/** The stable codes a list reports. */
function codes(problems: readonly { readonly code: string }[]): readonly string[] {
  return [...new Set(problems.map((problem) => problem.code))].sort();
}

test("the fixture is versioned and every input envelope is valid", () => {
  assert.equal(EXPECTED.version, CHANGE_PROOF_CARD_VERSION);
  assert.equal(CHANGE_PROOF_CARD_VERSION, 1);
  assert.ok(EXPECTED.cases.length >= 5);
  for (const entry of EXPECTED.cases) {
    const input = fixture<Input>(entry.input);
    const parsed = envelope(input);
    assert.equal(input.receipt.version, 2, entry.id);
    assert.match(input.receipt.proofHash, /^[0-9a-f]{64}$/u);
    assert.ok(parsed.scope.pages.includes("/Users/example/private-page/"), `${entry.id} keeps the private page in the fixture`);
  }
});

test("every case names a derived status, a verification code, and a publication code", () => {
  for (const entry of EXPECTED.cases) {
    const input = fixture<Input>(entry.input);
    const parsed = envelope(input);
    const matches = proofHashMatches(input.receipt);
    const commit = input.receipt.transaction.commit === parsed.source.repository.commit;
    const changed = new Map(input.receipt.transaction.files.map((file) => [file.path, file]));
    const snapshots = [...Object.keys(parsed.base.files), ...Object.keys(parsed.target.files)].every((path) => {
      const file = changed.get(path);
      return file !== undefined && file.before === (parsed.base.files[path] ?? null) && file.after === (parsed.target.files[path] ?? null);
    });
    const derived = matches && commit && snapshots && input.receipt.verdict === "proved" ? "verified" : "unverified";
    assert.equal(derived, entry.status, `${entry.id} has the derived status`);
    assert.equal(entry.status === "verified", entry.codes.length === 0, `${entry.id} is verified exactly without problems`);
    for (const code of [...entry.codes, ...entry.publication]) assert.match(code, /^change-proof-card\./u, `${entry.id} names a stable code`);
    if (entry.status === "unverified") assert.ok(entry.codes.length > 0, `${entry.id} names why it is unverified`);
  }
});

test("the canonical card and the SVG are the expected public bytes", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.card !== undefined);
  assert.ok(entry?.card !== undefined && entry.svg !== undefined);
  const card = fixture<ChangeProofCard>(entry.card);
  assert.equal(card.version, CHANGE_PROOF_CARD_VERSION);
  assert.equal(card.format, "mizzen-change-proof-card");
  assert.equal(card.verification.status, entry.status);
  assert.deepEqual(codes(card.verification.problems), [...entry.codes]);
  assert.deepEqual(codes(card.problems), [...entry.publication]);
  assert.equal(readFileSync(join(DIR, entry.card), "utf8"), `${canonicalJson(card)}\n`);
  assert.equal(card.change.base.files, 1);
  assert.equal(card.change.target.files, 1);
  assert.deepEqual(card.change.scope.pages, ["/docs/install/"]);
  assert.deepEqual(card.receipts.map((receipt) => receipt.status), ["verified"]);

  const text = readFileSync(join(DIR, entry.card), "utf8");
  const svg = readFileSync(join(DIR, entry.svg), "utf8");
  for (const secret of ["/Users/", "private-page", "docs/install.md", "9160d4be34c8695bd172a76c7c7966587ea5a4d991ad22c87b2b91af54aa9ebb", "evidence.example/doctor"]) {
    assert.equal(text.includes(secret), false, `${secret} never reaches the JSON card`);
    assert.equal(svg.includes(secret), false, `${secret} never reaches the SVG card`);
  }
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/u);
  assert.ok(svg.endsWith("</svg>\n"));
  assert.doesNotMatch(svg, /<script|\shref=|\ssrc=|file:/u);
  assert.deepEqual(readXml(svg).problems, [], "the SVG is well-formed");
});
