/**
 * The Change Impact Story builder: a prediction becomes a public impact only when a recorded observation names the same
 * kind and target, and only verified evidence confirms it. An unmatched prediction and an unpredicted observed change
 * stay visible. The diff adapter is exercised on a controlled API change and on every diff kind.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChangeImpactStoryInput } from "../src/contracts/change-impact-story.ts";
import type { ChangeEnvelope } from "../src/contracts/edit-transaction.ts";
import { canonicalJson, sha256 } from "../src/data/lock.ts";
import { diffBuilds } from "../src/diff/index.ts";
import { impactObservationsOf } from "../src/diff/impact.ts";
import type { SiteDiff } from "../src/diff/types.ts";
import { changeImpactStoryHtml, changeImpactStoryJson, createChangeImpactStory } from "../src/propagation/impact-story.ts";
import { parseChangeEnvelope } from "../src/verified-change/envelope.ts";
import { cleanup, writeBuild } from "./site-diff-builds.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/change-impact-story/", import.meta.url));

/** Reads one checked-in input. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A copy of the public fixture input. */
function input(): ChangeImpactStoryInput {
  return fixture<ChangeImpactStoryInput>("input.json");
}

/** The diagnostic codes a mutated input produces. */
function codesOf(value: unknown): readonly string[] {
  return createChangeImpactStory(value as ChangeImpactStoryInput).problems.map((problem) => problem.code);
}

/** The diagnostic paths a mutated input produces. */
function pathsOf(value: unknown): readonly string[] {
  return createChangeImpactStory(value as ChangeImpactStoryInput).problems.map((problem) => problem.path);
}

/** A parsed envelope for the controlled API change, with one evidence id. */
function envelopeOf(options: { readonly pages: readonly string[]; readonly blocks: readonly string[]; readonly evidence?: readonly string[] }): ChangeEnvelope {
  const evidenceIds = options.evidence ?? ["ev-test"];
  const raw = {
    version: 1,
    source: {
      repository: { id: "github.com/velella-sh/example", commit: "9f2c1a4b8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a", build: sha256("build") },
      path: "src/surface.ts",
    },
    base: { files: { "src/surface.ts": sha256("base") } },
    target: { files: { "src/surface.ts": sha256("target") } },
    scope: { pages: options.pages, blocks: options.blocks, symbols: [], records: [], files: ["src/surface.ts"] },
    evidence: evidenceIds.map((id) => ({ id, ref: `receipts/${id}.json`, snapshot: "0".repeat(64) })),
    acceptance: [{ id: "acc-docs", statement: "The changed signature is documented.", check: "check-docs", evidence: evidenceIds }],
  };
  const first = parseChangeEnvelope(raw);
  assert.deepEqual(first.problems, []);
  const parsed = parseChangeEnvelope({
    ...raw,
    evidence: evidenceIds.map((id) => ({ id, ref: `receipts/${id}.json`, snapshot: first.envelope!.target.id })),
  });
  assert.deepEqual(parsed.problems, []);
  return parsed.envelope!;
}

/** An input whose top-level arrays may be replaced in a test. */
type MutableInput = { -readonly [Key in keyof ChangeImpactStoryInput]: ChangeImpactStoryInput[Key] extends readonly (infer Item)[] ? Item[] : ChangeImpactStoryInput[Key] };

/** The fixture input with one targeted mutation. */
function mutate(change: (copy: MutableInput) => void): ChangeImpactStoryInput {
  const copy = input() as MutableInput;
  change(copy);
  return copy;
}

test("#1647 the builder returns the checked-in story and counts", () => {
  const result = createChangeImpactStory(input());
  assert.deepEqual(result.problems, []);
  const story = result.story!;
  assert.equal(changeImpactStoryJson(story), readFileSync(join(DIR, "story.json"), "utf8"));
  assert.equal(changeImpactStoryHtml(story), readFileSync(join(DIR, "story.html"), "utf8"));
  assert.deepEqual(story.counts, {
    predictions: 3,
    confirmed: 1,
    unverified: 1,
    unmatched: 1,
    differences: 1,
    observed: 4,
    withheld: 1,
  });
});

test("#1647 a matched impact is confirmed only by verified evidence", () => {
  const story = createChangeImpactStory(input()).story!;
  const section = story.impacts.find((impact) => impact.kind === "section");
  const page = story.impacts.find((impact) => impact.kind === "page");
  assert.equal(section?.status, "confirmed");
  assert.deepEqual(section?.evidence.map((citation) => citation.state), ["verified"]);
  assert.deepEqual(section?.span, { file: "docs/api/greet.md", startLine: 12, endLine: 18 });
  assert.equal(page?.status, "unverified");
  assert.deepEqual(page?.evidence.map((citation) => citation.state), ["stale"]);
});

test("#1647 an unmatched prediction and an unpredicted observation stay visible", () => {
  const story = createChangeImpactStory(input()).story!;
  assert.deepEqual(story.unmatched.map((entry) => entry.prediction), ["consumer-studio"]);
  assert.deepEqual(story.unmatched[0]?.evidence.map((citation) => citation.state), ["missing"]);
  assert.deepEqual(story.differences.map((entry) => [entry.kind, entry.target, entry.change]), [["record", "changelog", "added"]]);
  assert.equal(story.differences[0]?.reason, "The recorded output names this target and no public prediction does.");
});

test("#1647 a withheld prediction keeps its target out of the JSON and HTML", () => {
  const story = createChangeImpactStory(input()).story!;
  const json = changeImpactStoryJson(story);
  const html = changeImpactStoryHtml(story);
  for (const secret of ["api/greet-private", "An internal record repeats the changed signature.", "ev-private", "ci.internal.example"]) {
    assert.equal(json.includes(secret), false, `${secret} stays out of the JSON`);
    assert.equal(html.includes(secret), false, `${secret} stays out of the HTML`);
  }
});

test("#1647 reversing every input list gives byte-identical output", () => {
  const normal = createChangeImpactStory(input()).story!;
  const reversed = input();
  const reversedInput: ChangeImpactStoryInput = {
    ...reversed,
    public: [...reversed.public].reverse(),
    predictions: [...reversed.predictions].reverse(),
    observations: [...reversed.observations].reverse(),
    evidence: [...reversed.evidence].reverse(),
  };
  const reordered = createChangeImpactStory(reversedInput).story!;
  assert.equal(changeImpactStoryJson(reordered), changeImpactStoryJson(normal));
  assert.equal(changeImpactStoryHtml(reordered), changeImpactStoryHtml(normal));
});

test("#1647 only a credential-free https origin is printed and a difference keeps its span", () => {
  const copy = mutate((draft) => {
    draft.change = {
      ...draft.change,
      evidence: [
        ...draft.change.evidence,
        { id: "ev-http", ref: "receipts/http.json", snapshot: draft.change.target.id },
        { id: "ev-bad", ref: "receipts/bad.json", snapshot: draft.change.target.id },
      ],
    };
    draft.predictions[0] = { ...draft.predictions[0]!, evidence: ["ev-test", "ev-http", "ev-bad"] };
    draft.evidence.push(
      { id: "ev-http", source: { kind: "ci", origin: "http://ci.example.org/runs/8" }, snapshot: draft.change.target.id, executedAt: "2026-11-28T10:00:00Z", observation: { outcome: "passed" } },
      { id: "ev-bad", source: { kind: "ci", origin: "not a url" }, snapshot: draft.change.target.id, executedAt: "2026-11-28T10:00:00Z", observation: { outcome: "passed" } },
    );
    draft.observations.push({ kind: "page", target: "guide/install.md", change: "changed", span: { file: "guide/install.md", startLine: 2, endLine: 4 } });
  });
  const story = createChangeImpactStory(copy).story!;
  const section = story.impacts.find((impact) => impact.target === "greet");
  assert.deepEqual(section?.evidence.map((citation) => citation.source), [undefined, undefined, "https://ci.example.org/runs/7"]);
  assert.deepEqual(story.differences.map((entry) => entry.target), ["guide/install.md", "changelog"]);
  const html = changeImpactStoryHtml(story);
  const hrefs = [...html.matchAll(/href="([^"]*)"/gu)].map((match) => match[1] ?? "");
  assert.equal(hrefs.some((href) => href.startsWith("http:")), false);
  assert.equal(hrefs.some((href) => href.includes("not a url")), false);
  assert.ok(hrefs.includes("guide/install.md#L2"));
});

test("#1647 the diff adapter turns a controlled API change into page and section observations", async () => {
  const before = await writeBuild({
    pages: [{ url: "/api/greet/", source: "api/greet.md", md: "# Greet {#greet}\n\n<!-- {#signature} -->\n`greet(name)`\n", blocks: [{ id: "greet", line: 1 }, { id: "signature", line: 4, endLine: 4 }] }],
  });
  const after = await writeBuild({
    pages: [{ url: "/api/greet/", source: "api/greet.md", md: "# Greet {#greet}\n\n<!-- {#signature} -->\n`greet(name, options)`\n", blocks: [{ id: "greet", line: 1 }, { id: "signature", line: 4, endLine: 4 }] }],
  });
  const diff = await diffBuilds(before, after);
  cleanup(before, after);
  const observations = impactObservationsOf(diff);
  assert.deepEqual(observations.map((observation) => [observation.kind, observation.target, observation.change]), [
    ["page", "api/greet.md", "changed"],
    ["section", "signature", "changed"],
  ]);
  assert.deepEqual(observations[1]?.span, { file: "api/greet.md", startLine: 4, endLine: 4 });

  const change = envelopeOf({ pages: ["api/greet.md"], blocks: ["signature"] });
  const result = createChangeImpactStory({
    version: 1,
    change,
    asOf: "2026-12-04",
    maxAgeDays: 7,
    public: ["page-api", "section-greet"],
    predictions: [
      { id: "page-api", kind: "page", target: "api/greet.md", reason: "The API page renders the changed symbol.", evidence: ["ev-test"] },
      { id: "section-greet", kind: "section", target: "signature", reason: "The signature section documents the change.", evidence: ["ev-test"] },
    ],
    observations,
    evidence: [
      { id: "ev-test", source: { kind: "test", origin: "https://ci.example.org/runs/7" }, snapshot: change.target.id, executedAt: "2026-11-28T10:00:00Z", observation: { outcome: "passed" } },
    ],
  });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.story?.counts, { predictions: 2, confirmed: 2, unverified: 0, unmatched: 0, differences: 0, observed: 2, withheld: 0 });
});

test("#1647 the diff adapter covers added, removed, moved, and record changes", () => {
  const span = { path: "api/greet.md", range: { start: 4, end: 6 } };
  const diff = {
    pages: {
      added: [{ url: "/new/", source: "new.md", title: "New" }, { url: "/api/greet/", source: "api/greet.md", title: "Greet again" }],
      removed: [{ url: "/old/", source: "old.md", title: "Old" }],
      moved: [{ from: "/a/", to: "/b/", source: "a.md", by: "source", redirect: true, changed: false }],
      changed: [{
        url: "/api/greet/",
        source: "api/greet.md",
        title: "Greet",
        changes: ["text"],
        renderOnly: false,
        blocks: [
          { heading: "Greet", id: "greet", kind: "edited", after: span },
          { heading: null, id: null, kind: "edited" },
          { heading: null, id: "added", kind: "added", after: span },
          { heading: null, id: "removed", kind: "removed", before: span },
          { heading: null, id: "moved", kind: "moved", after: span },
          { heading: null, id: "moved-edited", kind: "moved-edited", after: span },
          { heading: null, id: "nospan", kind: "edited" },
        ],
      }],
    },
    records: [
      {
        collection: "api",
        added: [{ id: "api:new", url: "/records/new/" }],
        removed: [{ id: "api:old", url: "/records/old/" }],
        changed: [{ id: "api:greet", url: "/records/greet/", fields: [], lists: [] }],
      },
      {
        collection: "guide",
        added: [{ id: "api:new", url: "/records/new/" }],
        removed: [],
        changed: [],
      },
    ],
  } as unknown as SiteDiff;
  const observations = impactObservationsOf(diff);
  assert.deepEqual(observations.map((observation) => `${observation.kind}:${observation.target}:${observation.change}`), [
    "page:a.md:moved",
    "page:api/greet.md:changed",
    "page:new.md:added",
    "page:old.md:removed",
    "record:api:greet:changed",
    "record:api:new:added",
    "record:api:old:removed",
    "section:added:added",
    "section:greet:changed",
    "section:moved:moved",
    "section:moved-edited:moved",
    "section:nospan:changed",
    "section:removed:removed",
  ]);
});

test("#1647 top-level problems name the field to fix", () => {
  assert.deepEqual(codesOf(null), ["change-impact-story.version"]);
  assert.deepEqual(codesOf({ ...input(), version: 2 }), ["change-impact-story.version"]);
  assert.deepEqual(codesOf({ ...input(), extra: true }), ["change-impact-story.unknown-key"]);
  assert.deepEqual(pathsOf({ ...input(), extra: true }), ["/extra"]);
  assert.deepEqual(codesOf({ ...input(), change: null }), ["change-impact-story.change"]);
  assert.deepEqual(codesOf({ ...input(), asOf: "2026-12" }), ["change-impact-story.as-of"]);
  assert.deepEqual(codesOf({ ...input(), maxAgeDays: -1 }), ["change-impact-story.max-age"]);
  assert.deepEqual(codesOf({ ...input(), public: "x" }), ["change-impact-story.type"]);
  assert.deepEqual(codesOf({ ...input(), predictions: {} }), ["change-impact-story.type"]);
  assert.deepEqual(codesOf({ ...input(), observations: {} }), ["change-impact-story.type"]);
  assert.deepEqual(codesOf({ ...input(), evidence: {} }), ["change-impact-story.type"]);
});

test("#1647 the change needs an id, a source, two snapshots, a scope, and evidence", () => {
  const cases: ((change: Record<string, unknown>) => void)[] = [
    (change) => { change.id = ""; },
    (change) => { change.source = null; },
    (change) => { (change.source as Record<string, unknown>).repository = null; },
    (change) => { ((change.source as Record<string, unknown>).repository as Record<string, unknown>).id = ""; },
    (change) => { (change.source as Record<string, unknown>).path = "/abs.md"; },
    (change) => { (change.source as Record<string, unknown>).span = { file: "src/surface.ts", line: 4, column: 1, endLine: 2, endColumn: 1 }; },
    (change) => { (change.base as Record<string, unknown>).id = ""; },
    (change) => { (change.target as Record<string, unknown>).id = ""; },
    (change) => { change.scope = null; },
    (change) => { (change.scope as Record<string, unknown>).pages = "x"; },
    (change) => { (change.scope as Record<string, unknown>).pages = [""]; },
    (change) => { change.evidence = "x"; },
    (change) => { change.evidence = [{ id: "ev-test", ref: "", snapshot: "x" }]; },
  ];
  for (const change of cases) {
    const copy = input();
    change(copy.change as unknown as Record<string, unknown>);
    assert.deepEqual(codesOf(copy), ["change-impact-story.change"]);
    assert.deepEqual(pathsOf(copy), ["/change"]);
  }
});

test("#1647 a prediction needs an id, kind, target, reason, and declared evidence", () => {
  const cases: { readonly change: (prediction: Record<string, unknown>) => void; readonly path: string }[] = [
    { change: () => undefined, path: "/predictions/0" },
    { change: (prediction) => { prediction.id = ""; }, path: "/predictions/0/id" },
    { change: (prediction) => { prediction.kind = "file"; }, path: "/predictions/0/kind" },
    { change: (prediction) => { prediction.target = ""; }, path: "/predictions/0/target" },
    { change: (prediction) => { prediction.reason = ""; }, path: "/predictions/0/reason" },
    { change: (prediction) => { prediction.evidence = []; }, path: "/predictions/0/evidence" },
    { change: (prediction) => { prediction.evidence = [""]; }, path: "/predictions/0/evidence" },
    { change: (prediction) => { prediction.evidence = "ev-test"; }, path: "/predictions/0/evidence" },
    { change: (prediction) => { prediction.evidence = ["ev-missing"]; }, path: "/predictions/0/evidence/0" },
    { change: (prediction) => { prediction.target = "api/private"; }, path: "/predictions/0/target" },
  ];
  for (const entry of cases) {
    const copy = mutate((draft) => {
      entry.change(draft.predictions[0] as unknown as Record<string, unknown>);
      if (entry.path === "/predictions/0") draft.predictions[0] = null as never;
    });
    assert.ok(codesOf(copy).includes(entry.path === "/predictions/0" ? "change-impact-story.prediction" : codesOf(copy)[0]!), `${entry.path} is reported`);
    assert.ok(pathsOf(copy).includes(entry.path), `${entry.path} path`);
  }
  const duplicateId = mutate((copy) => {
    copy.predictions[1] = { ...copy.predictions[1]!, id: copy.predictions[0]!.id };
  });
  assert.ok(codesOf(duplicateId).includes("change-impact-story.duplicate-prediction"));
  assert.ok(pathsOf(duplicateId).includes("/predictions/1/id"));
  const duplicateTarget = mutate((copy) => {
    copy.predictions[1] = { ...copy.predictions[1]!, kind: "section", target: "greet" };
  });
  assert.ok(codesOf(duplicateTarget).includes("change-impact-story.duplicate-prediction"));
  assert.ok(pathsOf(duplicateTarget).includes("/predictions/1/target"));
});

test("#1647 an observation needs a kind, target, change, valid span, and unique key", () => {
  const cases: { readonly mutate: (copy: MutableInput) => void; readonly code: string; readonly path: string }[] = [
    { mutate: (copy) => { copy.observations[0] = null as never; }, code: "change-impact-story.observation", path: "/observations/0" },
    { mutate: (copy) => { copy.observations[0] = { ...copy.observations[0]!, kind: "file" as never }; }, code: "change-impact-story.observation", path: "/observations/0/kind" },
    { mutate: (copy) => { copy.observations[0] = { ...copy.observations[0]!, target: "" }; }, code: "change-impact-story.observation", path: "/observations/0/target" },
    { mutate: (copy) => { copy.observations[0] = { ...copy.observations[0]!, change: "renamed" as never }; }, code: "change-impact-story.observation", path: "/observations/0/change" },
    { mutate: (copy) => { copy.observations[0] = { ...copy.observations[0]!, span: { file: "/abs.md", startLine: 1, endLine: 2 } }; }, code: "change-impact-story.span", path: "/observations/0/span" },
    { mutate: (copy) => { copy.observations[1] = { ...copy.observations[1]!, kind: copy.observations[0]!.kind, target: copy.observations[0]!.target }; }, code: "change-impact-story.duplicate-observation", path: "/observations/1" },
  ];
  for (const entry of cases) {
    const copy = mutate(entry.mutate);
    assert.deepEqual(codesOf(copy), [entry.code]);
    assert.deepEqual(pathsOf(copy), [entry.path]);
  }
});

test("#1647 the public list and evidence entries are checked before a story exists", () => {
  assert.deepEqual(codesOf({ ...input(), public: ["consumer-studio", "consumer-studio"] }), ["change-impact-story.duplicate-public"]);
  assert.deepEqual(pathsOf({ ...input(), public: ["consumer-studio", "consumer-studio"] }), ["/public/1"]);
  assert.deepEqual(codesOf({ ...input(), public: ["nope"] }), ["change-impact-story.unknown-public"]);
  assert.deepEqual(codesOf({ ...input(), evidence: [null] }), ["change-impact-story.evidence"]);
  assert.deepEqual(codesOf(mutate((copy) => { copy.evidence[0] = { ...copy.evidence[0]!, source: null as never }; })), ["change-impact-story.evidence"]);
  assert.deepEqual(codesOf({ ...input(), evidence: [{ ...input().evidence[0]!, pos: { file: "/abs.md", line: 1, column: 1, endLine: 1, endColumn: 1 } }] }), ["change-impact-story.evidence"]);
});

test("#1647 the invalid fixture reports every problem in path then code order", () => {
  const result = createChangeImpactStory(fixture<ChangeImpactStoryInput>("invalid-input.json"));
  assert.deepEqual(result.problems.map((problem) => problem.code), [
    "change-impact-story.duplicate-observation",
    "change-impact-story.span",
    "change-impact-story.out-of-scope",
    "change-impact-story.duplicate-prediction",
    "change-impact-story.unknown-evidence",
  ]);
  assert.deepEqual(result.problems.map((problem) => problem.path), [
    "/observations/1",
    "/observations/2/span",
    "/predictions/0/target",
    "/predictions/2/target",
    "/predictions/3/evidence/0",
  ]);
  assert.deepEqual(result.problems[0]?.pos, { file: "docs/api/greet.md", line: 1, column: 1, endLine: 4, endColumn: 1 });
});

test("#1647 a story built from one change stays byte-identical across two runs", () => {
  const first = createChangeImpactStory(input()).story!;
  const second = createChangeImpactStory(input()).story!;
  assert.equal(changeImpactStoryJson(first), changeImpactStoryJson(second));
  assert.equal(sha256(changeImpactStoryJson(first)), sha256(canonicalJson(first) + "\n"));
});
