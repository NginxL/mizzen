/**
 * The Claim Coverage Map builder (#1633): coverage rises only through a verified citation, a broken or uncited claim
 * stays unknown, public filtering keeps a private claim out of both renderings, and the diagnostics are positioned.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ClaimCoverageInput, ClaimCoverageReport } from "../src/contracts/claim-coverage.ts";
import type { SourcePos } from "../src/contracts/source.ts";
import { CLAIM_COVERAGE_VERSION } from "../src/contracts/version.ts";
import { claimCoverageHtml, claimCoverageJson, createClaimCoverage } from "../src/evidence/coverage.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/claim-coverage-map/", import.meta.url));

interface MutableClaim {
  id: string;
  statement: string;
  span: { file: string; line: number; column: number; endLine: number; endColumn: number };
  citations?: string[];
}

interface MutableInput {
  version: number;
  snapshot: string;
  asOf: string;
  maxAgeDays: number;
  public: string[];
  claims: MutableClaim[];
  evidence: unknown[];
}

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A fresh copy of the mixed fixture. */
function mixed(): MutableInput {
  return fixture<MutableInput>("input.json");
}

/** Builds from a value a test may have shaped into an invalid case. */
function build(input: unknown): ReturnType<typeof createClaimCoverage> {
  return createClaimCoverage(input as ClaimCoverageInput);
}

/** The problem codes one input gives, sorted. */
function codesOf(input: unknown): readonly string[] {
  return build(input).problems.map((problem) => problem.code).sort();
}

/** The mixed report, required to exist. */
function report(input: unknown = mixed()): ClaimCoverageReport {
  const result = build(input);
  assert.deepEqual(result.problems, []);
  assert.ok(result.report !== undefined);
  return result.report;
}

test("the mixed fixture covers only the claim with a verified citation", () => {
  const built = report();
  assert.equal(built.version, CLAIM_COVERAGE_VERSION);
  assert.equal(built.format, "mizzen-claim-coverage-map");
  assert.equal(built.snapshot, "snap-1");
  assert.deepEqual(built.counts, { claims: 3, covered: 1, unknown: 2, uncited: 1, broken: 1, percent: 33.33 });
  assert.equal(built.withheld, 1);

  const claims = new Map(built.claims.map((claim) => [claim.id, claim]));
  assert.deepEqual([...claims.keys()], ["install-supported", "telemetry-default", "windows-supported"]);
  assert.equal(claims.get("install-supported")?.status, "covered");
  assert.deepEqual(claims.get("install-supported")?.citations.map((citation) => [citation.id, citation.state, citation.resolved]), [
    ["evidence-install", "verified", true],
  ]);
  assert.equal(claims.get("telemetry-default")?.status, "unknown");
  assert.deepEqual(claims.get("telemetry-default")?.citations, []);
  assert.equal(claims.get("windows-supported")?.status, "unknown");
  assert.deepEqual(claims.get("windows-supported")?.citations.map((citation) => [citation.state, citation.resolved]), [
    ["invalid", false],
  ]);
  assert.equal(claims.has("internal-rollout"), false);
});

test("the checked-in JSON and HTML are the public bytes", () => {
  const built = report();
  assert.equal(claimCoverageJson(built), readFileSync(join(DIR, "report.json"), "utf8"));
  assert.equal(claimCoverageHtml(built), readFileSync(join(DIR, "report.html"), "utf8"));
  const html = claimCoverageHtml(built);
  assert.match(html, /^<!doctype html>\n/u);
  assert.ok(html.endsWith("</html>\n"));
  assert.doesNotMatch(html, /<script|\ssrc=|<link|stylesheet/iu);
});

test("a withheld claim leaves no statement, span, id, or private evidence behind", () => {
  const built = report();
  const json = claimCoverageJson(built);
  const html = claimCoverageHtml(built);
  for (const secret of ["internal-rollout", "internal/rollout.md", "The internal rollout", "evidence-internal", "file:///Users/example/private"]) {
    assert.equal(json.includes(secret), false, `${secret} never reaches the JSON`);
    assert.equal(html.includes(secret), false, `${secret} never reaches the HTML`);
  }
});

test("reversing every input list gives the same report and bytes", () => {
  const forward = report();
  const reversed = mixed();
  reversed.public.reverse();
  reversed.claims.reverse();
  reversed.claims.forEach((claim) => claim.citations?.reverse());
  reversed.evidence.reverse();
  const backward = report(reversed);
  assert.deepEqual(backward, forward);
  assert.equal(claimCoverageJson(backward), claimCoverageJson(forward));
  assert.equal(claimCoverageHtml(backward), claimCoverageHtml(forward));
});

test("an uncited claim, a missing id, and another snapshot all stay unknown", () => {
  const input = mixed();
  assert.equal(input.claims[0] !== undefined, true);
  input.claims[0]!.citations = ["evidence-missing"];
  const built = report(input);
  assert.deepEqual(built.counts, { claims: 3, covered: 0, unknown: 3, uncited: 1, broken: 2, percent: 0 });
  const claim = built.claims.find((entry) => entry.id === "install-supported");
  assert.equal(claim?.status, "unknown");
  assert.deepEqual(claim?.citations.map((citation) => [citation.id, citation.state, citation.resolved]), [
    ["evidence-missing", "missing", false],
  ]);
});

test("no public claim gives a null percentage instead of a fabricated zero percent", () => {
  const input = mixed();
  input.public = [];
  const built = report(input);
  assert.deepEqual(built.counts, { claims: 0, covered: 0, unknown: 0, uncited: 0, broken: 0, percent: null });
  assert.deepEqual(built.claims, []);
  assert.equal(built.withheld, 4);
  const html = claimCoverageHtml(built);
  assert.ok(html.includes("No public claim is declared."));
});

test("public HTML escapes text and omits a source that is not a credential-free https origin", () => {
  const input = mixed();
  input.public.push("internal-rollout");
  input.claims[0]!.statement = 'Installing <script>alert("x")</script> works.';
  (input.evidence[0] as { source: { origin: string } }).source.origin = "not a URL";
  const built = report(input);
  const html = claimCoverageHtml(built);
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
  assert.equal(html.includes("<script>"), false);
  const install = built.claims.find((claim) => claim.id === "install-supported");
  assert.equal(install?.citations[0]?.source, undefined);
  const privateClaim = built.claims.find((claim) => claim.id === "internal-rollout");
  assert.equal(privateClaim?.citations[0]?.source, undefined);
  assert.equal(claimCoverageJson(built).includes("file:"), false);
  assert.equal(html.includes("file:"), false);
});

test("every shape fault is refused without a report", () => {
  const cases: readonly {
    readonly name: string;
    readonly input: () => unknown;
    readonly code: string;
    readonly path: string;
  }[] = [
    { name: "not an object", input: () => null, code: "claim-coverage.version", path: "" },
    { name: "wrong version", input: () => ({ ...mixed(), version: 2 }), code: "claim-coverage.version", path: "" },
    { name: "unknown key", input: () => ({ ...mixed(), extra: 1 }), code: "claim-coverage.unknown-key", path: "/extra" },
    { name: "empty snapshot", input: () => ({ ...mixed(), snapshot: " " }), code: "claim-coverage.snapshot", path: "/snapshot" },
    { name: "bad as-of", input: () => ({ ...mixed(), asOf: "2026-13-01" }), code: "claim-coverage.as-of", path: "/asOf" },
    { name: "bad max age", input: () => ({ ...mixed(), maxAgeDays: -1 }), code: "claim-coverage.max-age", path: "/maxAgeDays" },
    { name: "fractional max age", input: () => ({ ...mixed(), maxAgeDays: 1.5 }), code: "claim-coverage.max-age", path: "/maxAgeDays" },
    { name: "public is not a list", input: () => ({ ...mixed(), public: "install-supported" }), code: "claim-coverage.type", path: "/public" },
    { name: "claims is not a list", input: () => ({ ...mixed(), claims: {} }), code: "claim-coverage.type", path: "/claims" },
    { name: "evidence is not a list", input: () => ({ ...mixed(), evidence: {} }), code: "claim-coverage.type", path: "/evidence" },
    {
      name: "claim is not an object",
      input: () => {
        const input = mixed();
        input.claims[0] = null as unknown as MutableClaim;
        return input;
      },
      code: "claim-coverage.claim",
      path: "/claims/0",
    },
    {
      name: "empty claim id",
      input: () => {
        const input = mixed();
        input.claims[0]!.id = "";
        return input;
      },
      code: "claim-coverage.claim",
      path: "/claims/0/id",
    },
    {
      name: "empty statement",
      input: () => {
        const input = mixed();
        input.claims[0]!.statement = " ";
        return input;
      },
      code: "claim-coverage.claim",
      path: "/claims/0/statement",
    },
    {
      name: "absolute span",
      input: () => {
        const input = mixed();
        input.claims[0]!.span.file = "/Users/example/secret.md";
        return input;
      },
      code: "claim-coverage.span",
      path: "/claims/0/span",
    },
    {
      name: "span ends before it starts",
      input: () => {
        const input = mixed();
        input.claims[0]!.span.endLine = 3;
        return input;
      },
      code: "claim-coverage.span",
      path: "/claims/0/span",
    },
    {
      name: "one-line span ends before its column",
      input: () => {
        const input = mixed();
        input.claims[0]!.span.endColumn = 0;
        return input;
      },
      code: "claim-coverage.span",
      path: "/claims/0/span",
    },
    {
      name: "citations is not a list",
      input: () => {
        const input = mixed();
        (input.claims[0] as unknown as { citations: unknown }).citations = "evidence-install";
        return input;
      },
      code: "claim-coverage.citation",
      path: "/claims/0/citations",
    },
    {
      name: "empty citation id",
      input: () => {
        const input = mixed();
        input.claims[0]!.citations = [""];
        return input;
      },
      code: "claim-coverage.citation",
      path: "/claims/0/citations",
    },
    {
      name: "duplicate claim",
      input: () => {
        const input = mixed();
        input.claims[1]!.id = input.claims[0]!.id;
        return input;
      },
      code: "claim-coverage.duplicate-claim",
      path: "/claims/1/id",
    },
    {
      name: "duplicate public",
      input: () => {
        const input = mixed();
        input.public.push("install-supported");
        return input;
      },
      code: "claim-coverage.duplicate-public",
      path: "/public/3",
    },
    {
      name: "unknown public",
      input: () => {
        const input = mixed();
        input.public.push("missing-claim");
        return input;
      },
      code: "claim-coverage.unknown-public",
      path: "/public/3",
    },
    {
      name: "bad evidence entry",
      input: () => {
        const input = mixed();
        input.evidence[0] = { id: "evidence-install" };
        return input;
      },
      code: "claim-coverage.evidence",
      path: "/evidence/0",
    },
  ];
  for (const entry of cases) {
    const result = build(entry.input());
    assert.equal(result.report, undefined, `${entry.name} has no report`);
    assert.deepEqual(result.problems.map((problem) => problem.code), [entry.code], `${entry.name} code`);
    assert.deepEqual(result.problems.map((problem) => problem.path), [entry.path], `${entry.name} path`);
  }
});

test("the duplicate-claim fixture reports its second span as the position", () => {
  const result = build(fixture("duplicate-claim-input.json"));
  assert.equal(result.report, undefined);
  assert.deepEqual(result.problems.map((problem) => problem.code), ["claim-coverage.duplicate-claim"]);
  const pos: SourcePos = { file: "docs/install.md", line: 9, column: 1, endLine: 9, endColumn: 32 };
  assert.deepEqual(result.problems[0]?.pos, pos);
});

test("the unknown-public fixture names the public index and gives no report", () => {
  const result = build(fixture("unknown-public-input.json"));
  assert.equal(result.report, undefined);
  assert.deepEqual(result.problems.map((problem) => problem.code), ["claim-coverage.unknown-public"]);
  assert.equal(result.problems[0]?.path, "/public/1");
  assert.equal(result.problems[0]?.pos, undefined);
});
