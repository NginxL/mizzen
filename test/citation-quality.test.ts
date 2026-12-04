/**
 * The Citation Quality Lab evaluator (#1654): a claim is supported only through verified block evidence, one bad
 * citation rejects it, public filtering keeps a private answer out of both renderings, reversing every list gives the
 * same bytes, the bad-citation fixture scores zero, and every shape fault is positioned.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { CitationQualityInput, CitationQualityReport } from "../src/contracts/citation-quality.ts";
import { CITATION_QUALITY_VERSION } from "../src/contracts/version.ts";
import {
  citationQualityHtml,
  citationQualityJson,
  createCitationQualityReport,
} from "../src/evals/citation-quality.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/citation-quality-lab/", import.meta.url));

interface MutableSource {
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

interface MutableCitation {
  block: string;
  quote: string;
}

interface MutableClaim {
  id: string;
  text: string;
  source: MutableSource;
  citations: MutableCitation[];
  unknown?: string;
}

interface MutableAnswer {
  id: string;
  question: string;
  claims: MutableClaim[];
}

interface MutableBlock {
  id: string;
  snapshot: string;
  source: MutableSource;
  text: string;
}

interface MutableInput {
  version: number;
  snapshot: string;
  public: string[];
  blocks: MutableBlock[];
  answers: MutableAnswer[];
}

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A fresh copy of one fixture input. */
function input(name: "input.json" | "bad-citation-input.json" = "input.json"): MutableInput {
  return fixture<MutableInput>(name);
}

/** Builds from a value a test may have shaped into an invalid case. */
function build(value: unknown): ReturnType<typeof createCitationQualityReport> {
  return createCitationQualityReport(value as CitationQualityInput);
}

/** The report of an input, required to exist. */
function report(value: unknown = input()): CitationQualityReport {
  const result = build(value);
  assert.deepEqual(result.problems, []);
  assert.ok(result.report !== undefined);
  return result.report;
}

test("the mixed fixture scores each answer and claim", () => {
  const built = report();
  assert.equal(built.version, CITATION_QUALITY_VERSION);
  assert.equal(built.format, "mizzen-citation-quality");
  assert.equal(built.snapshot, "snap-7");
  assert.deepEqual(built.counts, { answers: 2, claims: 7, supported: 3, uncited: 1, unknown: 1, invalid: 2, withheld: 1 });
  assert.deepEqual(built.score, { supported: 3, claims: 7, percent: 43 });
  assert.equal(built.withheld, 1);
  assert.deepEqual(built.answers.map((answer) => [answer.id, answer.counts, answer.score]), [
    ["answer-api", { supported: 1, uncited: 0, unknown: 0, invalid: 2 }, { supported: 1, claims: 3, percent: 33 }],
    ["answer-install", { supported: 2, uncited: 1, unknown: 1, invalid: 0 }, { supported: 2, claims: 4, percent: 50 }],
  ]);
  assert.deepEqual(built.answers.map((answer) => answer.claims.map((claim) => [claim.id, claim.status])), [
    [["api-fast", "invalid"], ["api-network", "supported"], ["api-quote", "invalid"]],
    [["install-ci", "supported"], ["install-env", "uncited"], ["install-offline", "supported"], ["install-unknown", "unknown"]],
  ]);
});

test("a stale, unmatched, or missing citation is shown with its reason", () => {
  const built = report();
  const [api, install] = built.answers;
  assert.deepEqual(api?.claims[0]?.citations, [{
    block: "b-legacy",
    quote: "The CLI supports the --fast flag.",
    state: "stale",
    resolved: false,
    reason: 'The block was recorded at snapshot "snap-6", not "snap-7".',
  }]);
  assert.deepEqual(install?.claims[2]?.citations.map((citation) => [citation.state, citation.resolved]), [["verified", true]]);
  assert.equal(api?.claims[2]?.citations[0]?.reason, 'The quote does not occur in block "b-api".');
  assert.equal(install?.claims[3]?.unknown, "The supplied blocks record no minimum Node version.");
  const missing = report(input("bad-citation-input.json"));
  assert.equal(missing.answers[0]?.claims[1]?.citations[0]?.reason, 'No block with id "b-missing" is declared.');
  assert.deepEqual(missing.answers[0]?.claims[1]?.citations.map((citation) => [citation.state, citation.resolved]), [["missing", false]]);
});

test("the bad-citation fixture rejects a plausible answer at zero percent", () => {
  const built = report(input("bad-citation-input.json"));
  assert.deepEqual(built.counts, { answers: 1, claims: 2, supported: 0, uncited: 0, unknown: 0, invalid: 2, withheld: 0 });
  assert.deepEqual(built.score, { supported: 0, claims: 2, percent: 0 });
  assert.deepEqual(built.answers[0]?.claims.map((claim) => claim.status), ["invalid", "invalid"]);
  assert.deepEqual(built.answers[0]?.claims.map((claim) => claim.text), [
    "The cache is disabled by default.",
    "The cache has no size limit.",
  ]);
});

test("the checked-in JSON and HTML are the public bytes", () => {
  const built = report();
  assert.equal(citationQualityJson(built), readFileSync(join(DIR, "report.json"), "utf8"));
  assert.equal(citationQualityHtml(built), readFileSync(join(DIR, "report.html"), "utf8"));
  const html = citationQualityHtml(built);
  assert.match(html, /^<!doctype html>\n/u);
  assert.ok(html.endsWith("</html>\n"));
  assert.doesNotMatch(html, /<script|\ssrc=|<link|stylesheet/iu);
  assert.ok(html.includes('id="answer-answer-api"'));
  assert.ok(html.includes('id="claim-answer-install-install-unknown"'));
});

test("a withheld answer leaves no question, claim, source, citation, or text behind", () => {
  const built = report();
  const json = citationQualityJson(built);
  const html = citationQualityHtml(built);
  for (const secret of [
    "answer-internal",
    "When does the rollout begin?",
    "Rollout begins on the internal date.",
    "internal/rollout.md",
    "internal-answers.json",
    "b-private",
  ]) {
    assert.equal(json.includes(secret), false, `${secret} never reaches the JSON`);
    assert.equal(html.includes(secret), false, `${secret} never reaches the HTML`);
  }
});

test("reversing every input list gives the same report and bytes", () => {
  const forward = report();
  const reversed = input();
  reversed.public.reverse();
  reversed.blocks.reverse();
  reversed.answers.reverse();
  reversed.answers.forEach((answer) => {
    answer.claims.reverse();
    answer.claims.forEach((claim) => claim.citations.reverse());
  });
  const backward = report(reversed);
  assert.deepEqual(backward, forward);
  assert.equal(citationQualityJson(backward), citationQualityJson(forward));
  assert.equal(citationQualityHtml(backward), citationQualityHtml(forward));
});

test("no public answer gives zero counts and a page that says so", () => {
  const value = input();
  value.public = [];
  const built = report(value);
  assert.deepEqual(built.counts, { answers: 0, claims: 0, supported: 0, uncited: 0, unknown: 0, invalid: 0, withheld: 3 });
  assert.deepEqual(built.score, { supported: 0, claims: 0, percent: 0 });
  assert.deepEqual(built.answers, []);
  assert.ok(citationQualityHtml(built).includes("No public answer is declared."));
});

test("one resolving citation does not save a claim with a bad one", () => {
  const value = input();
  value.answers[0]!.claims[1]!.citations.push({ block: "b-missing", quote: "reads no remote schema" });
  const built = report(value);
  const claim = built.answers[0]?.claims[1];
  assert.equal(claim?.status, "invalid");
  assert.deepEqual(claim?.citations.map((citation) => [citation.block, citation.state, citation.resolved]), [
    ["b-api", "verified", true],
    ["b-missing", "missing", false],
  ]);
  assert.equal(built.counts.supported, 2);
  assert.equal(built.score.percent, 29);
});

test("HTML escapes text, the question, the unknown, and the quote", () => {
  const value = input();
  value.answers[0]!.question = 'Which <script>alert("q")</script> flag?';
  const claim = value.answers[0]!.claims[0]!;
  claim.text = 'Yes <script>alert("x")</script>.';
  claim.citations[0]!.quote = 'supports <b>"fast"</b>';
  value.answers[1]!.claims[1]!.unknown = "Unknown <b>minimum</b> version.";
  const built = report(value);
  const html = citationQualityHtml(built);
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<b>"), false);
  assert.ok(html.includes("&lt;script&gt;alert(&quot;q&quot;)&lt;/script&gt;"));
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
  assert.ok(html.includes("Unknown &lt;b&gt;minimum&lt;/b&gt; version."));
  assert.ok(html.includes("supports &lt;b&gt;&quot;fast&quot;&lt;/b&gt;"));
});

test("every shape fault is refused without a report", () => {
  const cases: readonly {
    readonly name: string;
    readonly value: () => unknown;
    readonly code: string;
    readonly path: string;
  }[] = [
    { name: "not an object", value: () => null, code: "citation-quality.version", path: "" },
    { name: "wrong version", value: () => ({ ...input(), version: 2 }), code: "citation-quality.version", path: "" },
    { name: "unknown key", value: () => ({ ...input(), extra: 1 }), code: "citation-quality.unknown-key", path: "/extra" },
    { name: "empty snapshot", value: () => ({ ...input(), snapshot: " " }), code: "citation-quality.snapshot", path: "/snapshot" },
    { name: "public is not a list", value: () => ({ ...input(), public: "answer-api" }), code: "citation-quality.type", path: "/public" },
    { name: "blocks is not a list", value: () => ({ ...input(), blocks: {} }), code: "citation-quality.type", path: "/blocks" },
    { name: "answers is not a list", value: () => ({ ...input(), answers: {} }), code: "citation-quality.type", path: "/answers" },
    {
      name: "block is not an object",
      value: () => {
        const value = input();
        value.blocks[0] = null as unknown as MutableBlock;
        return value;
      },
      code: "citation-quality.block",
      path: "/blocks/0",
    },
    {
      name: "empty block id",
      value: () => {
        const value = input();
        value.blocks[0]!.id = "";
        return value;
      },
      code: "citation-quality.block",
      path: "/blocks/0/id",
    },
    {
      name: "empty block snapshot",
      value: () => {
        const value = input();
        value.blocks[0]!.snapshot = " ";
        return value;
      },
      code: "citation-quality.block",
      path: "/blocks/0/snapshot",
    },
    {
      name: "block text is not a string",
      value: () => {
        const value = input();
        (value.blocks[0] as unknown as { text: number }).text = 1;
        return value;
      },
      code: "citation-quality.block",
      path: "/blocks/0/text",
    },
    {
      name: "absolute block source",
      value: () => {
        const value = input();
        value.blocks[0]!.source.file = "/Users/example/secret.md";
        return value;
      },
      code: "citation-quality.source",
      path: "/blocks/0/source",
    },
    {
      name: "block source ends before it starts",
      value: () => {
        const value = input();
        value.blocks[0]!.source.endLine = 1;
        value.blocks[0]!.source.line = 3;
        return value;
      },
      code: "citation-quality.source",
      path: "/blocks/0/source",
    },
    {
      name: "duplicate block",
      value: () => {
        const value = input();
        value.blocks[1]!.id = value.blocks[0]!.id;
        return value;
      },
      code: "citation-quality.duplicate-block",
      path: "/blocks/1/id",
    },
    {
      name: "answer is not an object",
      value: () => {
        const value = input();
        value.answers[2] = null as unknown as MutableAnswer;
        return value;
      },
      code: "citation-quality.answer",
      path: "/answers/2",
    },
    {
      name: "empty answer id",
      value: () => {
        const value = input();
        value.answers[2]!.id = "";
        return value;
      },
      code: "citation-quality.answer",
      path: "/answers/2/id",
    },
    {
      name: "empty question",
      value: () => {
        const value = input();
        value.answers[0]!.question = " ";
        return value;
      },
      code: "citation-quality.answer",
      path: "/answers/0/question",
    },
    {
      name: "claims is not a list",
      value: () => {
        const value = input();
        (value.answers[0] as unknown as { claims: object }).claims = {};
        return value;
      },
      code: "citation-quality.answer",
      path: "/answers/0/claims",
    },
    {
      name: "claim is not an object",
      value: () => {
        const value = input();
        value.answers[0]!.claims[0] = null as unknown as MutableClaim;
        return value;
      },
      code: "citation-quality.claim",
      path: "/answers/0/claims/0",
    },
    {
      name: "empty claim id",
      value: () => {
        const value = input();
        value.answers[0]!.claims[0]!.id = "";
        return value;
      },
      code: "citation-quality.claim",
      path: "/answers/0/claims/0/id",
    },
    {
      name: "empty claim text",
      value: () => {
        const value = input();
        value.answers[0]!.claims[0]!.text = " ";
        return value;
      },
      code: "citation-quality.claim",
      path: "/answers/0/claims/0/text",
    },
    {
      name: "absolute claim source",
      value: () => {
        const value = input();
        value.answers[0]!.claims[0]!.source.file = "answers/../../secret.md";
        return value;
      },
      code: "citation-quality.source",
      path: "/answers/0/claims/0/source",
    },
    {
      name: "citations is not a list",
      value: () => {
        const value = input();
        (value.answers[0]!.claims[0] as unknown as { citations: object }).citations = {};
        return value;
      },
      code: "citation-quality.claim",
      path: "/answers/0/claims/0/citations",
    },
    {
      name: "citation is not an object",
      value: () => {
        const value = input();
        value.answers[0]!.claims[0]!.citations[0] = null as unknown as MutableCitation;
        return value;
      },
      code: "citation-quality.citation",
      path: "/answers/0/claims/0/citations/0",
    },
    {
      name: "empty citation block",
      value: () => {
        const value = input();
        value.answers[0]!.claims[0]!.citations[0]!.block = "";
        return value;
      },
      code: "citation-quality.citation",
      path: "/answers/0/claims/0/citations/0/block",
    },
    {
      name: "empty citation quote",
      value: () => {
        const value = input();
        value.answers[0]!.claims[0]!.citations[0]!.quote = " ";
        return value;
      },
      code: "citation-quality.citation",
      path: "/answers/0/claims/0/citations/0/quote",
    },
    {
      name: "empty unknown",
      value: () => {
        const value = input();
        const claim = value.answers[1]!.claims[3]!;
        claim.unknown = " ";
        return value;
      },
      code: "citation-quality.unknown",
      path: "/answers/1/claims/3/unknown",
    },
    {
      name: "unknown with a citation",
      value: () => {
        const value = input();
        const claim = value.answers[0]!.claims[0]!;
        claim.unknown = "The answer cannot settle this.";
        return value;
      },
      code: "citation-quality.unknown",
      path: "/answers/0/claims/0/unknown",
    },
    {
      name: "duplicate claim",
      value: () => {
        const value = input();
        value.answers[0]!.claims[1]!.id = value.answers[0]!.claims[0]!.id;
        return value;
      },
      code: "citation-quality.duplicate-claim",
      path: "/answers/0/claims/1/id",
    },
    {
      name: "duplicate answer",
      value: () => {
        const value = input();
        value.answers[2]!.id = value.answers[0]!.id;
        return value;
      },
      code: "citation-quality.duplicate-answer",
      path: "/answers/2/id",
    },
    {
      name: "duplicate public",
      value: () => {
        const value = input();
        value.public.push("answer-api");
        return value;
      },
      code: "citation-quality.duplicate-public",
      path: "/public/2",
    },
    {
      name: "unknown public",
      value: () => {
        const value = input();
        value.public.push("answer-missing");
        return value;
      },
      code: "citation-quality.unknown-public",
      path: "/public/2",
    },
  ];
  for (const entry of cases) {
    const result = build(entry.value());
    assert.equal(result.report, undefined, `${entry.name} has no report`);
    assert.deepEqual(result.problems.map((problem) => problem.code), [entry.code], `${entry.name} code`);
    assert.deepEqual(result.problems.map((problem) => problem.path), [entry.path], `${entry.name} path`);
  }
});

test("the duplicate fixture positions the second answer and the unknown-public fixture names its index", () => {
  const duplicate = build(fixture("duplicate-answer-input.json"));
  assert.equal(duplicate.report, undefined);
  assert.deepEqual(duplicate.problems.map((problem) => [problem.code, problem.path]), [
    ["citation-quality.duplicate-answer", "/answers/1/id"],
  ]);
  assert.deepEqual(duplicate.problems[0]?.pos, { file: "answers.json", line: 5, column: 1, endLine: 5, endColumn: 33 });
  const unknown = build(fixture("unknown-public-input.json"));
  assert.equal(unknown.report, undefined);
  assert.deepEqual(unknown.problems.map((problem) => [problem.code, problem.path]), [
    ["citation-quality.unknown-public", "/public/1"],
  ]);
});
