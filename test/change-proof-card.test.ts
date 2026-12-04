// acc-030-change-proof-card-2: the builder derives verified status from the envelope and the versioned receipt,
// writes byte-identical JSON and SVG whatever order the input arrays arrive in, keeps machine-local paths out of the
// public card, and drops to unverified when the envelope, a required check, or an artifact changes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChangeProofCard } from "../src/contracts/change-proof-card.ts";
import type { ChangeEnvelope } from "../src/contracts/edit-transaction.ts";
import type { VerificationReceipt } from "../src/contracts/verification.ts";
import { canonicalJson, sha256 } from "../src/data/lock.ts";
import { changeProofCardJson, changeProofCardSvg, proofCardOf } from "../src/social/proof-card.ts";
import { readXml } from "../src/social/xml.ts";
import { createVerificationReceipt } from "../src/verification/receipt.ts";
import { canonicalChangeEnvelope, parseChangeEnvelope } from "../src/verified-change/envelope.ts";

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
  readonly envelope: ChangeEnvelope;
  readonly receipt: VerificationReceipt;
  readonly artifacts?: Readonly<Record<string, string>>;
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

/** The stable codes a list reports. */
function codes(problems: readonly { readonly code: string }[]): readonly string[] {
  return [...new Set(problems.map((problem) => problem.code))].sort();
}

/** A checked-in input as the builder takes it. */
function input(name: string): Input {
  const raw = fixture<{ envelope: unknown; receipt: VerificationReceipt; artifacts?: Readonly<Record<string, string>>; link: string }>(name);
  const parsed = parseChangeEnvelope(raw.envelope);
  assert.deepEqual(parsed.problems, []);
  assert.ok(parsed.envelope);
  return { envelope: parsed.envelope, receipt: raw.receipt, artifacts: raw.artifacts ?? {}, link: raw.link };
}

/** A copy of an input with its receipt rebuilt, so the reason under test is the only inconsistency left. */
function rebuilt(
  source: Input,
  changes: {
    readonly subject?: VerificationReceipt["subject"];
    readonly checks?: VerificationReceipt["checks"];
    readonly required?: readonly string[];
  } = {},
): Input {
  const created = createVerificationReceipt({
    subject: changes.subject ?? source.receipt.subject,
    proofs: [{ id: "change-envelope", kind: "edit", ref: "change-envelope.json", content: canonicalChangeEnvelope(source.envelope) }],
    checks: (changes.checks ?? source.receipt.checks).map((check) => ({
      id: check.id,
      status: check.status,
      output: check.id === "doctor" ? "ok\n" : "0 errors\n",
    })),
    artifacts: [{ path: "site/index.html", content: "<!doctype html>\n" }],
    required: changes.required ?? source.receipt.required,
  });
  assert.ok(created.receipt);
  return { ...source, receipt: created.receipt };
}

test("every checked-in case gives the expected status, codes, and receipt status", () => {
  for (const entry of EXPECTED.cases) {
    const card = proofCardOf(input(entry.input));
    assert.equal(card.version, 1, entry.id);
    assert.equal(card.format, "mizzen-change-proof-card", entry.id);
    assert.equal(card.verification.status, entry.status, entry.id);
    assert.deepEqual(codes(card.verification.problems), [...entry.codes], entry.id);
    assert.deepEqual(codes(card.problems), [...entry.publication], entry.id);
    assert.deepEqual(card.receipts.map((receipt) => receipt.status), [entry.status], entry.id);
    assert.equal(changeProofCardJson(card), `${canonicalJson(card)}\n`);
    if (entry.card !== undefined && entry.svg !== undefined) {
      assert.equal(changeProofCardJson(card), readFileSync(join(DIR, entry.card), "utf8"), entry.id);
      assert.equal(changeProofCardSvg(card), readFileSync(join(DIR, entry.svg), "utf8"), entry.id);
    }
  }
});

test("a changed envelope, check, or artifact loses verified status instead of keeping the badge", () => {
  assert.equal(proofCardOf(input("input.json")).verification.status, "verified");
  for (const id of ["tampered-envelope", "tampered-receipt", "failed-check", "incomplete-receipt", "missing-artifact", "bad-artifact"]) {
    const entry = EXPECTED.cases.find((candidate) => candidate.id === id);
    assert.ok(entry);
    const card = proofCardOf(input(entry.input));
    assert.equal(card.verification.status, "unverified", id);
    assert.deepEqual(codes(card.verification.problems), [...entry.codes], id);
    assert.match(changeProofCardSvg(card), />unverified</u, id);
    assert.match(changeProofCardSvg(card), /not proved:/u, id);
  }
});

test("a receipt for another change, snapshot, or acceptance check is unverified", () => {
  const source = input("input.json");

  const otherChange = rebuilt(source, { subject: { ...source.receipt.subject, id: "f".repeat(64) } });
  assert.deepEqual(codes(proofCardOf(otherChange).verification.problems), ["change-proof-card.subject"]);

  const otherSnapshot = rebuilt(source, { subject: { ...source.receipt.subject, snapshot: "e".repeat(64) } });
  assert.deepEqual(codes(proofCardOf(otherSnapshot).verification.problems), ["change-proof-card.subject"]);

  const uncovered = rebuilt(source, { required: ["site"] });
  assert.deepEqual(codes(proofCardOf(uncovered).verification.problems), ["change-proof-card.check"]);

  const extraCheck = rebuilt(source, {
    checks: [...source.receipt.checks, { id: "extra", status: "skipped", output: "not run\n" }],
  });
  const card = proofCardOf(extraCheck);
  assert.equal(card.verification.status, "verified", "a non-required check may be incomplete");
  assert.deepEqual(card.verification.checks, { passed: 2, total: 3 });
});

test("the same change gives byte-identical JSON and SVG whatever order the input arrives in", () => {
  const source = input("input.json");
  const reversed: Input = {
    ...source,
    envelope: {
      ...source.envelope,
      base: { id: source.envelope.base.id, files: Object.fromEntries(Object.entries(source.envelope.base.files).reverse()) },
      target: { id: source.envelope.target.id, files: Object.fromEntries(Object.entries(source.envelope.target.files).reverse()) },
      scope: {
        pages: [...source.envelope.scope.pages].reverse(),
        blocks: [...source.envelope.scope.blocks].reverse(),
        symbols: [...source.envelope.scope.symbols].reverse(),
        records: [...source.envelope.scope.records].reverse(),
        files: [...source.envelope.scope.files].reverse(),
      },
    },
  };
  const first = proofCardOf(source);
  const second = proofCardOf(reversed);
  assert.equal(changeProofCardJson(second), changeProofCardJson(first));
  assert.equal(changeProofCardSvg(second), changeProofCardSvg(first));
  assert.deepEqual(second.change.scope.pages, [...first.change.scope.pages].sort());
  assert.deepEqual(second.change.scope.symbols, [...first.change.scope.symbols].sort());
});

test("the public card carries counts and references, never a file path, private page, or local link", () => {
  const card = proofCardOf(input("input.json"));
  const text = changeProofCardJson(card);
  const svg = changeProofCardSvg(card);
  for (const secret of ["/Users/", "private-page", "docs/install.md", "site/index.html", sha256("before\n")]) {
    assert.equal(text.includes(secret), false, `${secret} never reaches the JSON card`);
    assert.equal(svg.includes(secret), false, `${secret} never reaches the SVG card`);
  }
  assert.equal(typeof card.change.base.files, "number");
  assert.equal(typeof card.change.target.files, "number");
  assert.deepEqual(card.change.scope.pages, ["/docs/install/"]);

  const privateLink = proofCardOf(input("private-link.json"));
  assert.equal(privateLink.verification.status, "verified");
  assert.deepEqual(codes(privateLink.problems), ["change-proof-card.link"]);
  assert.equal(privateLink.receipts[0]?.link, undefined);
  assert.equal(changeProofCardJson(privateLink).includes("/Users/"), false);
  assert.equal(changeProofCardSvg(privateLink).includes("/Users/"), false);
});

test("a scope reference or receipt link that is not public is omitted", () => {
  const source = input("input.json");
  const body = JSON.parse(JSON.stringify(source.envelope)) as Record<string, unknown>;
  const scoped = parseChangeEnvelope({
    ...body,
    id: undefined,
    scope: {
      ...source.envelope.scope,
      pages: [
        "/docs/install/",
        "/Users/example/private/",
        "/home/example/private/",
        "C:\\private\\page.md",
        "\\\\server\\share",
        "../private",
        "bad\u0000ref",
        "https://docs.example/install/",
      ],
    },
  });
  assert.ok(scoped.envelope);
  const card = proofCardOf({ ...source, envelope: scoped.envelope });
  assert.deepEqual(card.change.scope.pages, ["/docs/install/", "https://docs.example/install/"]);
  const text = changeProofCardJson(card);
  for (const secret of ["/Users/", "/home/", "private", "C:\\", "server", "\u0000"]) assert.equal(text.includes(secret), false);

  const padded = {
    ...source.envelope,
    scope: { ...source.envelope.scope, pages: [" /z/ ", "", "  "] },
  } as ChangeEnvelope;
  assert.deepEqual(proofCardOf({ ...source, envelope: padded }).change.scope.pages, ["/z/"]);

  for (const [link, kept] of [
    ["/receipts/proof.json", "/receipts/proof.json"],
    ["./receipts/proof.json", "./receipts/proof.json"],
    ["https://example.test/proof.json", "https://example.test/proof.json"],
    ["https://example.test:8443/proof.json", "https://example.test:8443/proof.json"],
    ["receipts/proof.json", undefined],
    ["http://example.test/proof.json", undefined],
    ["https://user:pass@example.test/proof.json", undefined],
    ["https:///proof.json", undefined],
    ["/Users/example/proof.json", undefined],
    ["../proof.json", undefined],
  ] as const) {
    const receipt = proofCardOf({ ...source, link });
    assert.equal(receipt.receipts[0]?.link, kept, link);
    assert.deepEqual(codes(receipt.problems), kept === undefined ? ["change-proof-card.link"] : [], link);
  }
});

test("the SVG is one fixed picture with no external asset, script, or link", () => {
  for (const entry of EXPECTED.cases) {
    const card = proofCardOf(input(entry.input));
    const svg = changeProofCardSvg(card);
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1200" height="630"/u, entry.id);
    assert.ok(svg.endsWith("</svg>\n"), entry.id);
    assert.doesNotMatch(svg, /<script|\shref=|\ssrc=|file:|\son[a-z]+=/u, entry.id);
    assert.deepEqual(readXml(svg).problems, [], entry.id);
    assert.match(svg, new RegExp(`>${card.verification.status}<`, "u"), entry.id);
  }
});
