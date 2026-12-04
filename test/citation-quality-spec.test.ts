/**
 * The Citation Quality Lab contract, checked against the fixtures the implementation and the installed case read.
 * The mixed case has one stale citation, one quote that does not occur, three supported claims, one uncited claim, and
 * one explicit unknown, with a withheld answer. The bad-citation case rejects a plausible answer whose two citations
 * name a stale and a missing block. The failure cases pin the positioned duplicate and the unknown public id.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { SourcePos } from "../src/contracts/source.ts";
import type {
  CitationQualityClaimInput,
  CitationQualityClaimStatus,
  CitationQualityCitationState,
  CitationQualityInput,
} from "../src/contracts/citation-quality.ts";
import { CITATION_QUALITY_VERSION } from "../src/contracts/version.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/citation-quality-lab/", import.meta.url));

interface ExpectedCitation {
  readonly block: string;
  readonly state: CitationQualityCitationState;
  readonly resolved: boolean;
}

interface ExpectedClaim {
  readonly id: string;
  readonly status: CitationQualityClaimStatus;
  readonly citations: readonly ExpectedCitation[];
}

interface ExpectedAnswer {
  readonly id: string;
  readonly counts: Record<"supported" | "uncited" | "unknown" | "invalid", number>;
  readonly score: { readonly supported: number; readonly claims: number; readonly percent: number };
  readonly claims: readonly ExpectedClaim[];
}

interface ExpectedCase {
  readonly id: string;
  readonly input: string;
  readonly report: boolean;
  readonly snapshot?: string;
  readonly counts?: ExpectedAnswer["counts"] & { readonly answers: number; readonly claims: number; readonly withheld: number };
  readonly score?: ExpectedAnswer["score"];
  readonly answers?: readonly ExpectedAnswer[];
  readonly withheld?: number;
  readonly codes: readonly string[];
  readonly paths: readonly string[];
  readonly pos?: SourcePos;
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly ExpectedCase[];
};

/** Reads one checked-in input. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A repository-relative path with 1-based inclusive positions. */
function validSpan(span: SourcePos): boolean {
  if (span.file === "" || span.file.startsWith("/") || span.file.includes("\\")) return false;
  if (span.file.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) return false;
  if (![span.line, span.column, span.endLine, span.endColumn].every((value) => Number.isInteger(value) && value >= 1)) return false;
  return span.endLine > span.line || (span.endLine === span.line && span.endColumn >= span.column);
}

/** The block id to state map the report is read against: verified at the snapshot, stale anywhere else. */
function blockStatesOf(input: CitationQualityInput): Map<string, CitationQualityCitationState> {
  return new Map(input.blocks.map((block) => [block.id, block.snapshot === input.snapshot ? "verified" : "stale"]));
}

/** Every citation of a claim with the state and resolution the contract derives. */
function citationsOf(claim: CitationQualityClaimInput, input: CitationQualityInput): ExpectedCitation[] {
  const states = blockStatesOf(input);
  const blocks = new Map(input.blocks.map((block) => [block.id, block.text]));
  return [...claim.citations]
    .sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : a.quote < b.quote ? -1 : a.quote > b.quote ? 1 : 0))
    .map((citation) => {
      const state = states.get(citation.block) ?? "missing";
      const text = blocks.get(citation.block);
      return { block: citation.block, state, resolved: state === "verified" && text !== undefined && text.includes(citation.quote) };
    });
}

/** The status a claim's citations and explicit unknown produce. */
function statusOf(claim: CitationQualityClaimInput, input: CitationQualityInput): CitationQualityClaimStatus {
  if (claim.unknown !== undefined) return "unknown";
  if (claim.citations.length === 0) return "uncited";
  return citationsOf(claim, input).every((citation) => citation.resolved) ? "supported" : "invalid";
}

/** Supported claims over all claims, rounded to the nearest whole percent. */
function scoreOf(statuses: readonly CitationQualityClaimStatus[]): { supported: number; claims: number; percent: number } {
  const supported = statuses.filter((status) => status === "supported").length;
  const claims = statuses.length;
  return { supported, claims, percent: claims === 0 ? 0 : Math.round((supported * 100) / claims) };
}

/** The counts of one claim status list. */
function countsOf(statuses: readonly CitationQualityClaimStatus[]): ExpectedAnswer["counts"] {
  return {
    supported: statuses.filter((status) => status === "supported").length,
    uncited: statuses.filter((status) => status === "uncited").length,
    unknown: statuses.filter((status) => status === "unknown").length,
    invalid: statuses.filter((status) => status === "invalid").length,
  };
}

test("the fixture is versioned and every input has a snapshot, public ids, valid blocks, and valid claims", () => {
  assert.equal(EXPECTED.version, CITATION_QUALITY_VERSION);
  assert.equal(CITATION_QUALITY_VERSION, 1);
  for (const entry of EXPECTED.cases) {
    const input = fixture<CitationQualityInput>(entry.input);
    assert.equal(input.version, 1, entry.id);
    assert.notEqual(input.snapshot.trim(), "", entry.id);
    for (const block of input.blocks) {
      assert.notEqual(block.id.trim(), "", `${entry.id} block id`);
      assert.notEqual(block.snapshot.trim(), "", `${entry.id} block snapshot`);
      assert.ok(validSpan(block.source), `${entry.id} ${block.id} block source`);
      assert.equal(typeof block.text, "string", `${entry.id} ${block.id} block text`);
    }
    for (const answer of input.answers) {
      assert.notEqual(answer.id.trim(), "", `${entry.id} answer id`);
      assert.notEqual(answer.question.trim(), "", `${entry.id} ${answer.id} question`);
      for (const claim of answer.claims) {
        assert.notEqual(claim.text.trim(), "", `${entry.id} ${claim.id} text`);
        assert.ok(validSpan(claim.source), `${entry.id} ${claim.id} source`);
        assert.ok(claim.unknown === undefined || claim.unknown.trim() !== "", `${entry.id} ${claim.id} unknown`);
        assert.equal(claim.unknown !== undefined && claim.citations.length > 0, false, `${entry.id} ${claim.id} cites or is unknown`);
        for (const citation of claim.citations) {
          assert.notEqual(citation.block.trim(), "", `${entry.id} ${claim.id} citation block`);
          assert.notEqual(citation.quote.trim(), "", `${entry.id} ${claim.id} citation quote`);
        }
      }
    }
    if (entry.report) {
      const ids = input.answers.map((answer) => answer.id);
      assert.equal(new Set(input.blocks.map((block) => block.id)).size, input.blocks.length, `${entry.id} block ids are unique`);
      assert.equal(new Set(ids).size, ids.length, `${entry.id} answer ids are unique`);
      for (const answer of input.answers) {
        const claimIds = answer.claims.map((claim) => claim.id);
        assert.equal(new Set(claimIds).size, claimIds.length, `${entry.id} ${answer.id} claim ids are unique`);
      }
      assert.equal(new Set(input.public).size, input.public.length, `${entry.id} public ids are unique`);
      assert.ok(input.public.every((id) => ids.includes(id)), `${entry.id} public ids exist`);
    }
  }
});

test("each public answer scores its own claims and a bad citation never counts as supported", () => {
  for (const entry of EXPECTED.cases) {
    if (!entry.report) continue;
    const input = fixture<CitationQualityInput>(entry.input);
    const publicIds = new Set(input.public);
    const answers = input.answers
      .filter((answer) => publicIds.has(answer.id))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    const expected = entry.answers ?? [];
    assert.deepEqual(expected.map((answer) => answer.id), answers.map((answer) => answer.id), `${entry.id} answer order`);

    const allStatuses: CitationQualityClaimStatus[] = [];
    for (const [index, answer] of answers.entries()) {
      const claims = [...answer.claims].sort((a, b) => (a.id < b.id ? -1 : 1));
      const statuses = claims.map((claim) => statusOf(claim, input));
      allStatuses.push(...statuses);
      const counts = countsOf(statuses);
      const score = scoreOf(statuses);
      assert.deepEqual(counts, expected[index]?.counts, `${entry.id} ${answer.id} counts`);
      assert.deepEqual(score, expected[index]?.score, `${entry.id} ${answer.id} score`);
      assert.deepEqual(expected[index]?.claims, claims.map((claim, claimIndex) => ({
        id: claim.id,
        status: statuses[claimIndex],
        citations: citationsOf(claim, input),
      })), `${entry.id} ${answer.id} claims`);
    }

    assert.deepEqual(entry.counts, {
      answers: answers.length,
      claims: allStatuses.length,
      ...countsOf(allStatuses),
      withheld: input.answers.length - answers.length,
    }, `${entry.id} totals`);
    assert.deepEqual(entry.score, scoreOf(allStatuses), `${entry.id} score`);
    assert.equal(entry.withheld, input.answers.length - answers.length, `${entry.id} withheld`);
    assert.equal(entry.snapshot, input.snapshot, `${entry.id} snapshot`);
  }
});

test("the bad-citation case rejects a plausible answer at zero percent", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "bad-citation");
  assert.ok(entry !== undefined);
  const input = fixture<CitationQualityInput>(entry.input);
  const claims = input.answers[0]?.claims ?? [];
  assert.deepEqual(claims.map((claim) => claim.text), ["The cache is disabled by default.", "The cache has no size limit."]);
  assert.deepEqual(claims.map((claim) => statusOf(claim, input)), ["invalid", "invalid"]);
  assert.deepEqual(entry.score, { supported: 0, claims: 2, percent: 0 });
  assert.equal(scoreOf(claims.map((claim) => statusOf(claim, input))).percent, 0);
});

test("every failure case names a stable code, a JSON Pointer, and a position when it has one", () => {
  for (const entry of EXPECTED.cases) {
    if (entry.report) continue;
    assert.ok(entry.codes.length > 0, `${entry.id} names why it failed`);
    assert.equal(entry.codes.length, entry.paths.length, `${entry.id} points at each code`);
    for (const code of entry.codes) assert.match(code, /^citation-quality\./u, `${entry.id} code`);
    if (entry.pos === undefined) continue;
    const input = fixture<CitationQualityInput>(entry.input);
    assert.deepEqual(input.answers[1]?.claims[0]?.source, entry.pos, `${entry.id} positions the second answer`);
  }
  assert.deepEqual(EXPECTED.cases.find((entry) => entry.id === "duplicate-answer")?.codes, ["citation-quality.duplicate-answer"]);
  assert.deepEqual(EXPECTED.cases.find((entry) => entry.id === "unknown-public")?.paths, ["/public/1"]);
});
