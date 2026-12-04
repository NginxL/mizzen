/**
 * The Public Proof Explainer contract, checked against the fixtures the implementation and the installed case read.
 * The success case pins one claim per outcome: a passed check proves, a failed check fails, a skipped check is
 * unexecuted, an unrecorded check and a checkless assertion are missing. The failure cases pin the positioned
 * diagnostics, and the private assertion and limitation must stay out of `public`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  ProofExplainerClaimStatus,
  ProofExplainerCounts,
  ProofExplainerInput,
} from "../src/contracts/proof-explainer.ts";
import type { VerificationReceipt } from "../src/contracts/verification.ts";
import { PROOF_EXPLAINER_VERSION } from "../src/contracts/version.ts";
import { readVerificationReceipt } from "../src/verification/receipt.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/proof-explainer/", import.meta.url));

interface ExpectedClaim {
  readonly id: string;
  readonly status: ProofExplainerClaimStatus;
  readonly check?: string;
  readonly observed?: string;
}

interface ExpectedCase {
  readonly id: string;
  readonly input: string;
  readonly report: boolean;
  readonly counts?: ProofExplainerCounts;
  readonly claims?: readonly ExpectedClaim[];
  readonly limitations?: readonly { readonly id: string; readonly needs?: string }[];
  readonly withheld?: { readonly claims: number; readonly limitations: number };
  readonly codes: readonly string[];
  readonly paths: readonly string[];
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly ExpectedCase[];
};

/** Reads one checked-in input. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** The status this contract assigns to one assertion, from the receipt alone. */
function statusOf(check: string | undefined, receipt: VerificationReceipt): ProofExplainerClaimStatus {
  const recorded = check === undefined ? undefined : receipt.checks.find((entry) => entry.id === check);
  if (recorded === undefined) return "missing";
  if (recorded.status === "passed") return "proved";
  if (recorded.status === "failed") return "failed";
  return "unexecuted";
}

test("the fixture is versioned, and the success input carries a self-consistent receipt", () => {
  assert.equal(EXPECTED.version, PROOF_EXPLAINER_VERSION);
  assert.equal(PROOF_EXPLAINER_VERSION, 1);
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "explained");
  assert.ok(entry?.counts !== undefined && entry.claims !== undefined);
  const input = fixture<ProofExplainerInput>(entry.input);
  assert.equal(input.version, 1);
  assert.equal(readVerificationReceipt(input.receipt).receipt !== undefined, true);
});

test("every public claim is one of the four outcomes the receipt supports", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "explained");
  assert.ok(entry?.claims !== undefined && entry.counts !== undefined && entry.withheld !== undefined);
  const input = fixture<ProofExplainerInput>(entry.input);
  const receipt = readVerificationReceipt(input.receipt).receipt;
  assert.ok(receipt !== undefined);

  const publicClaims = input.assertions.filter((assertion) => input.public.includes(assertion.id));
  assert.deepEqual(entry.claims.map((claim) => claim.id), publicClaims.map((assertion) => assertion.id).sort());

  for (const expected of entry.claims) {
    const assertion = publicClaims.find((candidate) => candidate.id === expected.id);
    assert.ok(assertion !== undefined, expected.id);
    assert.equal(statusOf(assertion.check, receipt), expected.status, `${expected.id} status`);
    assert.equal(assertion.check, expected.check, `${expected.id} check id`);
    const observed: string | undefined = expected.check === undefined ? undefined : receipt.checks.find((check) => check.id === expected.check)?.status;
    assert.equal(observed, expected.observed, `${expected.id} observed status`);
  }

  const statuses = new Set(entry.claims.map((claim) => claim.status));
  assert.deepEqual([...statuses].sort(), ["failed", "missing", "proved", "unexecuted"]);
});

test("the counts follow the public rows, and withheld rows are counted but not named", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "explained");
  assert.ok(entry?.counts !== undefined && entry.claims !== undefined && entry.limitations !== undefined && entry.withheld !== undefined);
  const input = fixture<ProofExplainerInput>(entry.input);
  const claims = entry.claims;

  assert.equal(entry.counts.claims, claims.length);
  for (const status of ["proved", "failed", "missing", "unexecuted"] as const) {
    assert.equal(entry.counts[status], claims.filter((claim) => claim.status === status).length, status);
  }
  assert.equal(entry.counts.limitations, entry.limitations.length);
  assert.equal(entry.counts.withheldClaims, entry.withheld.claims);
  assert.equal(entry.counts.withheldLimitations, entry.withheld.limitations);
  assert.equal(entry.withheld.claims, input.assertions.length - claims.length);
  assert.equal(entry.withheld.limitations, input.limitations.length - entry.limitations.length);

  for (const id of ["private-rollout", "windows-arm"]) {
    assert.equal(input.public.includes(id), false, `${id} is not public`);
  }
  assert.ok(input.public.every((id) => input.assertions.some((assertion) => assertion.id === id)
    || input.limitations.some((limitation) => limitation.id === id)), "public names only declared ids");
});

test("every failure case names a stable code and a JSON Pointer", () => {
  for (const entry of EXPECTED.cases) {
    if (entry.report) continue;
    assert.ok(entry.codes.length > 0, `${entry.id} names why it failed`);
    assert.equal(entry.codes.length, entry.paths.length, `${entry.id} points at each code`);
    for (const code of entry.codes) assert.match(code, /^proof-explainer\./u, `${entry.id} code`);
    for (const path of entry.paths) assert.match(path, /^\//u, `${entry.id} pointer`);
  }
});

test("the failure inputs are the named receipt, public-id, and duplicate-id faults", () => {
  const invalid = fixture<ProofExplainerInput>("invalid-receipt-input.json");
  assert.equal(readVerificationReceipt(invalid.receipt).receipt, undefined);

  const unknown = fixture<ProofExplainerInput>("unknown-public-input.json");
  const declared = new Set([...unknown.assertions, ...unknown.limitations].map((entry) => entry.id));
  assert.deepEqual(unknown.public.filter((id) => !declared.has(id)), ["future-claim"]);

  const duplicate = fixture<ProofExplainerInput>("duplicate-id-input.json");
  const assertionIds = new Set(duplicate.assertions.map((assertion) => assertion.id));
  assert.deepEqual(duplicate.limitations.filter((limitation) => assertionIds.has(limitation.id)).map((limitation) => limitation.id), ["private-rollout"]);
});
