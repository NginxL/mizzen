// acc-030-change-proof-card: the compiled package builds the checked-in JSON card and SVG from a real envelope and
// versioned verification receipt, refuses to keep verified status when the envelope, a required check, or an artifact
// changes, and keeps a private page and a local receipt path out of the public artifact. The package is compiled into a
// temporary folder, so this exercises what a consumer installs, not the test sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ChangeProofCard } from "../../src/contracts/change-proof-card.ts";
import type { ChangeEnvelope } from "../../src/contracts/edit-transaction.ts";
import type { VerificationReceipt } from "../../src/contracts/verification.ts";
import type * as EnvelopeModule from "../../src/verified-change/envelope.ts";
import type * as ProofCardModule from "../../src/social/proof-card.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/change-proof-card/", import.meta.url));

interface Case {
  readonly id: string;
  readonly input: string;
  readonly status: ChangeProofCard["verification"]["status"];
  readonly codes: readonly string[];
  readonly publication: readonly string[];
  readonly card?: string;
  readonly svg?: string;
}

interface RawInput {
  readonly envelope: unknown;
  readonly receipt: VerificationReceipt;
  readonly artifacts?: Readonly<Record<string, string>>;
  readonly link: string;
}

let compiled: string;
let card: typeof ProofCardModule;
let envelopes: typeof EnvelopeModule;
let version: number;

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** One checked-in input with its envelope validated by the compiled parser. */
function input(name: string): { readonly envelope: ChangeEnvelope; readonly receipt: VerificationReceipt; readonly artifacts: Readonly<Record<string, string>>; readonly link: string } {
  const raw = fixture<RawInput>(name);
  const parsed = envelopes.parseChangeEnvelope(raw.envelope);
  assert.deepEqual(parsed.problems, []);
  assert.ok(parsed.envelope);
  return { envelope: parsed.envelope, receipt: raw.receipt, artifacts: raw.artifacts ?? {}, link: raw.link };
}

/** The stable codes a list reports. */
function codes(problems: readonly { readonly code: string }[]): readonly string[] {
  return [...new Set(problems.map((problem) => problem.code))].sort();
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "change-proof-card-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  card = (await import(pathToFileURL(join(compiled, "dist", "social", "proof-card.js")).href)) as typeof ProofCardModule;
  envelopes = (await import(pathToFileURL(join(compiled, "dist", "verified-change", "envelope.js")).href)) as typeof EnvelopeModule;
  const contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as { CHANGE_PROOF_CARD_VERSION: number };
  version = contracts.CHANGE_PROOF_CARD_VERSION;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("the installed package builds the checked-in JSON card and SVG", () => {
  const expected = fixture<{ readonly version: number; readonly cases: readonly Case[] }>("expected.json");
  assert.equal(version, expected.version);
  assert.equal(version, 1);
  const entry = expected.cases.find((candidate) => candidate.card !== undefined);
  assert.ok(entry?.card !== undefined && entry.svg !== undefined);
  const built = card.proofCardOf(input(entry.input));
  assert.equal(built.verification.status, "verified");
  assert.deepEqual(built.verification.problems, []);
  assert.equal(card.changeProofCardJson(built), readFileSync(join(DIR, entry.card), "utf8"));
  assert.equal(card.changeProofCardSvg(built), readFileSync(join(DIR, entry.svg), "utf8"));
  assert.match(card.changeProofCardSvg(built), />verified</u);
});

test("changing the envelope, a required check, or an artifact loses verified status", () => {
  const expected = fixture<{ readonly cases: readonly Case[] }>("expected.json");
  for (const id of ["tampered-envelope", "tampered-receipt", "failed-check", "incomplete-receipt", "missing-artifact", "bad-artifact"]) {
    const entry = expected.cases.find((candidate) => candidate.id === id);
    assert.ok(entry);
    const built = card.proofCardOf(input(entry.input));
    assert.equal(built.verification.status, "unverified", id);
    assert.deepEqual(codes(built.verification.problems), [...entry.codes], id);
    assert.deepEqual(built.receipts.map((receipt) => receipt.status), ["unverified"], id);
    assert.match(card.changeProofCardSvg(built), />unverified</u);
    assert.match(card.changeProofCardSvg(built), /not proved:/u);
  }
});

test("the public artifact keeps private pages and local receipt paths out in both formats", () => {
  const verified = card.proofCardOf(input("input.json"));
  const privateLink = card.proofCardOf(input("private-link.json"));
  assert.deepEqual(verified.change.scope.pages, ["/docs/install/"]);
  assert.equal(privateLink.verification.status, "verified");
  assert.deepEqual(codes(privateLink.problems), ["change-proof-card.link"]);
  assert.equal(privateLink.receipts[0]?.link, undefined);
  for (const built of [verified, privateLink]) {
    const text = card.changeProofCardJson(built);
    const svg = card.changeProofCardSvg(built);
    for (const secret of ["/Users/", "private-page", "docs/install.md", "site/index.html"]) {
      assert.equal(text.includes(secret), false, `${secret} is absent from the installed JSON card`);
      assert.equal(svg.includes(secret), false, `${secret} is absent from the installed SVG card`);
    }
  }
  assert.equal(card.changeProofCardJson(privateLink).includes("/Users/"), false);
});

test("two builds in another input order give the same installed bytes", () => {
  const source = input("input.json");
  const reversed = {
    ...source,
    envelope: {
      ...source.envelope,
      scope: {
        ...source.envelope.scope,
        pages: [...source.envelope.scope.pages].reverse(),
        symbols: [...source.envelope.scope.symbols].reverse(),
      },
    },
  };
  const first = card.proofCardOf(source);
  const second = card.proofCardOf(reversed);
  assert.equal(card.changeProofCardJson(second), card.changeProofCardJson(first));
  assert.equal(card.changeProofCardSvg(second), card.changeProofCardSvg(first));
});
