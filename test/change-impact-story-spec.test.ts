/**
 * The Change Impact Story contract, checked against the fixture the implementation and the installed case read. A
 * controlled API change is predicted to reach a section and a page, a consumer prediction is not observed, one
 * predicted record is withheld, and an unpredicted record appears only as a difference. The failure fixture pins an
 * out-of-scope prediction, a repeated kind and target, unknown evidence, a duplicate observation, and a reversed span.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CHANGE_IMPACT_STORY_VERSION } from "../src/contracts/version.ts";
import type { ChangeImpactObservation, ChangeImpactStoryInput, ChangeImpactSpan } from "../src/contracts/change-impact-story.ts";
import type { EvidenceState } from "../src/contracts/evidence.ts";
import type { SourcePos } from "../src/contracts/source.ts";
import { readEvidenceVocabulary } from "../src/evidence/vocabulary.ts";
import { parseChangeEnvelope } from "../src/verified-change/envelope.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/change-impact-story/", import.meta.url));

interface ExpectedImpact {
  readonly kind: ChangeImpactObservation["kind"];
  readonly target: string;
  readonly status: "confirmed" | "unverified";
  readonly change: ChangeImpactObservation["change"];
  readonly evidence: readonly { readonly id: string; readonly state: EvidenceState }[];
}

interface ExpectedCase {
  readonly id: string;
  readonly input: string;
  readonly report: boolean;
  readonly counts?: {
    readonly predictions: number;
    readonly confirmed: number;
    readonly unverified: number;
    readonly unmatched: number;
    readonly differences: number;
    readonly observed: number;
    readonly withheld: number;
  };
  readonly impacts?: readonly ExpectedImpact[];
  readonly unmatched?: readonly { readonly prediction: string; readonly kind: ChangeImpactObservation["kind"]; readonly target: string; readonly evidence: readonly { readonly id: string; readonly state: EvidenceState }[] }[];
  readonly differences?: readonly { readonly kind: ChangeImpactObservation["kind"]; readonly target: string; readonly change: ChangeImpactObservation["change"] }[];
  readonly withheldPrediction?: string;
  readonly hidden?: readonly string[];
  readonly codes: readonly string[];
  readonly paths: readonly string[];
  readonly pos?: SourcePos;
}

const EXPECTED = JSON.parse(readFileSync(join(DIR, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly ExpectedCase[];
};

const SCOPE: Readonly<Record<ChangeImpactObservation["kind"], keyof ChangeImpactStoryInput["change"]["scope"] | undefined>> = {
  page: "pages",
  section: "blocks",
  symbol: "symbols",
  record: "records",
  consumer: undefined,
};

/** Reads one checked-in input. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A repository-relative path: no leading slash, no backslash, no empty, `.` or `..` segment. */
function relativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** A valid inclusive span in a repository-relative file. */
function validSpan(span: ChangeImpactSpan): boolean {
  if (!relativePath(span.file)) return false;
  if (!Number.isInteger(span.startLine) || !Number.isInteger(span.endLine)) return false;
  return span.startLine >= 1 && span.endLine >= span.startLine;
}

/** Sorts by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The evidence state of one id under the change's target snapshot. */
function statesOf(input: ChangeImpactStoryInput): ReadonlyMap<string, EvidenceState> {
  const required = input.predictions.filter((prediction) => input.public.includes(prediction.id)).flatMap((prediction) => prediction.evidence);
  const report = readEvidenceVocabulary({
    snapshot: input.change.target.id,
    asOf: input.asOf,
    maxAgeDays: input.maxAgeDays,
    required,
    entries: input.evidence,
  });
  return new Map(report.records.map((record) => [record.id, record.status]));
}

/** The prediction and observation key a match uses. */
function keyOf(entry: { readonly kind: ChangeImpactObservation["kind"]; readonly target: string }): string {
  return `${entry.kind}\u0000${entry.target}`;
}

/** Structural problems of a failure fixture, in the builder's path-then-code order. */
function structuralProblems(input: ChangeImpactStoryInput): { readonly path: string; readonly code: string; readonly span?: ChangeImpactSpan }[] {
  const problems: { readonly path: string; readonly code: string; readonly span?: ChangeImpactSpan }[] = [];
  const declared = new Set(input.change.evidence.map((entry) => entry.id));
  const predictionKeys = new Set<string>();
  input.predictions.forEach((prediction, index) => {
    if (prediction.evidence.some((id) => !declared.has(id))) {
      problems.push({ path: `/predictions/${index}/evidence/0`, code: "change-impact-story.unknown-evidence" });
    }
    const list = SCOPE[prediction.kind];
    if (list !== undefined && !(input.change.scope[list] as readonly string[]).includes(prediction.target)) {
      problems.push({ path: `/predictions/${index}/target`, code: "change-impact-story.out-of-scope" });
    }
    if (predictionKeys.has(keyOf(prediction))) {
      problems.push({ path: `/predictions/${index}/target`, code: "change-impact-story.duplicate-prediction" });
    }
    predictionKeys.add(keyOf(prediction));
  });
  const observationKeys = new Set<string>();
  input.observations.forEach((observation, index) => {
    if (observation.span !== undefined && !validSpan(observation.span)) {
      problems.push({ path: `/observations/${index}/span`, code: "change-impact-story.span" });
    } else if (observationKeys.has(keyOf(observation))) {
      problems.push({ path: `/observations/${index}`, code: "change-impact-story.duplicate-observation", ...(observation.span === undefined ? {} : { span: observation.span }) });
    }
    observationKeys.add(keyOf(observation));
  });
  return problems.sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code));
}

test("the fixture is versioned and every prediction names a scoped target and declared evidence", () => {
  assert.equal(EXPECTED.version, CHANGE_IMPACT_STORY_VERSION);
  assert.equal(CHANGE_IMPACT_STORY_VERSION, 1);
  const input = fixture<ChangeImpactStoryInput>("input.json");
  assert.equal(parseChangeEnvelope(input.change).problems.length, 0, "the story change is a parsed envelope");
  assert.equal(input.version, 1);
  assert.ok(Number.isInteger(input.maxAgeDays) && input.maxAgeDays >= 0);
  const predictionIds = input.predictions.map((prediction) => prediction.id);
  assert.equal(new Set(predictionIds).size, predictionIds.length, "prediction ids are unique");
  assert.equal(new Set(input.public).size, input.public.length, "public ids are unique");
  assert.ok(input.public.every((id) => predictionIds.includes(id)), "public ids exist");
  const declared = new Set(input.change.evidence.map((entry) => entry.id));
  for (const prediction of input.predictions) {
    assert.notEqual(prediction.target.trim(), "", `${prediction.id} target`);
    assert.notEqual(prediction.reason.trim(), "", `${prediction.id} reason`);
    assert.ok(prediction.evidence.length > 0, `${prediction.id} cites evidence`);
    assert.ok(prediction.evidence.every((id) => declared.has(id)), `${prediction.id} cites declared evidence`);
    const list = SCOPE[prediction.kind];
    if (list !== undefined) {
      assert.ok((input.change.scope[list] as readonly string[]).includes(prediction.target), `${prediction.id} target is in scope`);
    }
  }
  const observationKeys = input.observations.map(keyOf);
  assert.equal(new Set(observationKeys).size, observationKeys.length, "observation keys are unique");
  assert.ok(input.observations.every((observation) => observation.span === undefined || validSpan(observation.span)), "observation spans");
});

test("each public prediction becomes an impact only when an observation names the same kind and target", () => {
  for (const entry of EXPECTED.cases) {
    if (!entry.report) continue;
    const input = fixture<ChangeImpactStoryInput>(entry.input);
    const states = statesOf(input);
    const publicIds = new Set(input.public);
    const observations = new Map(input.observations.map((observation) => [keyOf(observation), observation]));
    const impacts: ExpectedImpact[] = [];
    const differences: { kind: ChangeImpactObservation["kind"]; target: string; change: ChangeImpactObservation["change"] }[] = [];
    for (const prediction of input.predictions) {
      if (!publicIds.has(prediction.id)) continue;
      const observation = observations.get(keyOf(prediction));
      if (observation === undefined) continue;
      const evidence = prediction.evidence.map((id) => ({ id, state: states.get(id) as EvidenceState }));
      impacts.push({
        kind: prediction.kind,
        target: prediction.target,
        status: evidence.some((citation) => citation.state === "verified") ? "confirmed" : "unverified",
        change: observation.change,
        evidence,
      });
    }
    for (const observation of input.observations) {
      const matched = input.predictions.find((prediction) => keyOf(prediction) === keyOf(observation));
      if (matched === undefined || !publicIds.has(matched.id)) {
        if (matched === undefined) differences.push({ kind: observation.kind, target: observation.target, change: observation.change });
      }
    }
    impacts.sort((a, b) => byCodePoint(a.kind, b.kind) || byCodePoint(a.target, b.target));
    assert.deepEqual(entry.impacts, impacts, `${entry.id} impacts`);
    assert.deepEqual(entry.differences, differences, `${entry.id} differences`);

    const unmatched = input.predictions
      .filter((prediction) => publicIds.has(prediction.id) && !observations.has(keyOf(prediction)))
      .map((prediction) => ({
        prediction: prediction.id,
        kind: prediction.kind,
        target: prediction.target,
        evidence: prediction.evidence.map((id) => ({ id, state: states.get(id) as EvidenceState })),
      }))
      .sort((a, b) => byCodePoint(a.prediction, b.prediction));
    assert.deepEqual(entry.unmatched, unmatched, `${entry.id} unmatched`);

    const confirmed = impacts.filter((impact) => impact.status === "confirmed").length;
    assert.deepEqual(entry.counts, {
      predictions: input.public.length,
      confirmed,
      unverified: impacts.length - confirmed,
      unmatched: unmatched.length,
      differences: (entry.differences ?? []).length,
      observed: input.observations.length,
      withheld: input.predictions.length - input.public.length,
    }, `${entry.id} counts`);
  }
});

test("a withheld prediction keeps its target out of every public list", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.report);
  assert.ok(entry?.withheldPrediction !== undefined && entry.hidden !== undefined);
  const input = fixture<ChangeImpactStoryInput>(entry.input);
  assert.equal(input.public.includes(entry.withheldPrediction), false, "the withheld prediction is not public");
  const published = JSON.stringify({ impacts: entry.impacts, unmatched: entry.unmatched, differences: entry.differences });
  for (const secret of entry.hidden) assert.equal(published.includes(secret), false, `${secret} stays out of the public lists`);
});

test("every failure case names a stable code, a JSON Pointer, and a position when it has one", () => {
  for (const entry of EXPECTED.cases) {
    if (entry.report) continue;
    const input = fixture<ChangeImpactStoryInput>(entry.input);
    const found = structuralProblems(input);
    assert.deepEqual(found.map((problem) => problem.code), entry.codes, `${entry.id} codes`);
    assert.deepEqual(found.map((problem) => problem.path), entry.paths, `${entry.id} paths`);
    assert.ok(entry.codes.every((code) => code.startsWith("change-impact-story.")), `${entry.id} code prefix`);
    const duplicate = found.find((problem) => problem.code === "change-impact-story.duplicate-observation");
    assert.deepEqual(entry.pos, { file: duplicate?.span?.file, line: duplicate?.span?.startLine, column: 1, endLine: duplicate?.span?.endLine, endColumn: 1 });
  }
});
