// acc-030-change-proof-card-2: the builder derives verified status from the envelope and receipt, writes
// byte-identical JSON and SVG whatever order the input arrays arrive in, keeps machine-local paths out of the
// public card, and drops to unverified when either artifact changes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChangeProofCard } from "../src/contracts/change-proof-card.ts";
import type { ChangeEnvelope } from "../src/contracts/edit-transaction.ts";
import type { VerificationProof } from "../src/contracts/verification.ts";
import { canonicalJson, sha256 } from "../src/data/lock.ts";
import { changeProofCardJson, changeProofCardSvg, proofCardOf } from "../src/social/proof-card.ts";
import { readXml } from "../src/social/xml.ts";
import { proofHashOf } from "../src/verification/proof.ts";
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
  readonly envelope: ChangeEnvelope;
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

/** The stable codes a list reports. */
function codes(problems: readonly { readonly code: string }[]): readonly string[] {
  return [...new Set(problems.map((problem) => problem.code))].sort();
}

/** A checked-in input as the builder takes it. */
function input(name: string): Input {
  const raw = fixture<{ envelope: unknown; receipt: VerificationProof; link: string }>(name);
  const parsed = parseChangeEnvelope(raw.envelope);
  assert.deepEqual(parsed.problems, []);
  assert.ok(parsed.envelope);
  return { envelope: parsed.envelope, receipt: raw.receipt, link: raw.link };
}

/** A copy of an input with its receipt re-hashed, so only the field under test is inconsistent. */
function rehashed(source: Input, receipt: Partial<VerificationProof>): Input {
  const changed = { ...source.receipt, ...receipt } as VerificationProof;
  return { ...source, receipt: { ...changed, proofHash: proofHashOf(changed) } };
}

/** A copy of an input with another envelope, re-parsed so its derived ids stay valid. */
function reenveloped(source: Input, body: unknown): Input {
  const parsed = parseChangeEnvelope(body);
  assert.deepEqual(parsed.problems, []);
  assert.ok(parsed.envelope);
  return { ...source, envelope: parsed.envelope };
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

test("a changed envelope or receipt loses verified status instead of keeping the badge", () => {
  const verified = input("input.json");
  assert.equal(proofCardOf(verified).verification.status, "verified");

  const tamperedEnvelope = input("tampered-envelope.json");
  assert.equal(proofCardOf(tamperedEnvelope).verification.status, "unverified");
  assert.deepEqual(codes(proofCardOf(tamperedEnvelope).verification.problems), ["change-proof-card.snapshot"]);

  const tamperedReceipt = input("tampered-receipt.json");
  assert.equal(proofCardOf(tamperedReceipt).verification.status, "unverified");
  assert.deepEqual(codes(proofCardOf(tamperedReceipt).verification.problems), ["change-proof-card.receipt-hash"]);
  assert.match(changeProofCardSvg(proofCardOf(tamperedReceipt)), /not proved: change-proof-card\.receipt-hash/u);
});

test("a receipt bound to another commit, another base, or another file set is unverified", () => {
  const verified = input("input.json");
  const commit = rehashed(verified, {
    transaction: { ...verified.receipt.transaction, commit: "def5678" },
  });
  assert.deepEqual(codes(proofCardOf(commit).verification.problems), ["change-proof-card.commit"]);

  const changedBase = reenveloped(verified, {
    ...JSON.parse(JSON.stringify(verified.envelope)),
    id: undefined,
    base: { files: { "docs/install.md": "a".repeat(64) } },
  });
  assert.deepEqual(codes(proofCardOf(changedBase).verification.problems), ["change-proof-card.snapshot"]);

  const extraPath = reenveloped(verified, {
    ...JSON.parse(JSON.stringify(verified.envelope)),
    id: undefined,
    target: { files: { ...verified.envelope.target.files, "docs/extra.md": "b".repeat(64) } },
  });
  assert.deepEqual(codes(proofCardOf(extraPath).verification.problems), ["change-proof-card.snapshot"]);

  const extraReceiptPath = rehashed(verified, {
    transaction: {
      ...verified.receipt.transaction,
      files: [...verified.receipt.transaction.files, { path: "docs/extra.md", before: null, after: "b".repeat(64) }],
    },
  });
  assert.deepEqual(codes(proofCardOf(extraReceiptPath).verification.problems), ["change-proof-card.snapshot"]);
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
  for (const secret of ["/Users/", "private-page", "docs/install.md", sha256("before\n")]) {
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
  const scope = source.envelope.scope;
  const scoped = reenveloped(source, {
    ...JSON.parse(JSON.stringify(source.envelope)),
    id: undefined,
    scope: {
      ...scope,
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
  const card = proofCardOf(scoped);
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
