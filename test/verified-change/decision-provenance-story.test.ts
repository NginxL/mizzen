// acc-030-decision-provenance-story: the compiled package follows a superseded decision to its predecessor, builds
// the checked-in JSON and HTML bytes from the fixture records, reports a removed record as an explicit missing step,
// and keeps private text and a withheld record out of both formats. The package is compiled into a temporary folder,
// so this exercises what a consumer installs, not the test sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DecisionProvenanceStory } from "../../src/contracts/decision-provenance.ts";
import type { DecisionRecord } from "../../src/contracts/decisions.ts";
import type * as ParseModule from "../../src/decisions/parse.ts";
import type * as ProvenanceModule from "../../src/decisions/provenance.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const DIR = fileURLToPath(new URL("../fixtures/verified-change/decision-provenance-story/", import.meta.url));

interface Case {
  readonly id: string;
  readonly decision: string;
  readonly records: readonly string[];
  readonly complete: boolean;
  readonly steps: readonly string[];
  readonly states: readonly string[];
  readonly gaps?: readonly string[];
  readonly codes?: readonly string[];
  readonly redacted?: readonly string[];
  readonly diff?: Readonly<Record<string, readonly string[]>>;
  readonly story?: string;
  readonly html?: string;
}

let compiled: string;
let project: string;
let provenance: typeof ProvenanceModule;
let decisions: typeof ParseModule;
let version: number;

/** Reads one checked-in fixture from the copied project. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as T;
}

/** Parses every record of one case with the compiled parser. */
function recordsOf(entry: Case): readonly DecisionRecord[] {
  return entry.records.map((file) => {
    const parsed = decisions.parseDecision(readFileSync(join(project, file), "utf8"), { file });
    assert.deepEqual(parsed.diagnostics, [], file);
    assert.ok(parsed.record, file);
    return parsed.record;
  });
}

/** Builds one case, requiring the input to pass. */
function storyOf(entry: Case): DecisionProvenanceStory {
  const result = provenance.createDecisionProvenanceStory({ version: 1, decision: entry.decision, records: recordsOf(entry) });
  assert.deepEqual(result.problems, [], entry.id);
  assert.ok(result.story, entry.id);
  return result.story;
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "decision-provenance-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  project = join(compiled, "project");
  cpSync(DIR, project, { recursive: true });
  provenance = (await import(pathToFileURL(join(compiled, "dist", "decisions", "provenance.js")).href)) as typeof ProvenanceModule;
  decisions = (await import(pathToFileURL(join(compiled, "dist", "decisions", "parse.js")).href)) as typeof ParseModule;
  const contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as { DECISION_PROVENANCE_VERSION: number };
  version = contracts.DECISION_PROVENANCE_VERSION;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("the installed package builds the checked-in chain JSON and HTML", () => {
  const expected = fixture<{ readonly version: number; readonly cases: readonly Case[] }>("expected.json");
  assert.equal(version, expected.version);
  assert.equal(version, 1);
  const entry = expected.cases.find((candidate) => candidate.id === "chain");
  assert.ok(entry?.story !== undefined && entry.html !== undefined);
  const story = storyOf(entry);
  assert.equal(story.version, 1);
  assert.equal(story.format, "mizzen-decision-provenance-story");
  assert.equal(story.complete, true);
  assert.deepEqual(story.steps.map((item) => item.id), [...entry.steps]);
  assert.deepEqual(story.steps.map((item) => item.state), [...entry.states]);
  assert.equal(provenance.decisionProvenanceStoryJson(story), readFileSync(join(project, entry.story), "utf8"));
  assert.equal(provenance.decisionProvenanceStoryHtml(story), readFileSync(join(project, entry.html), "utf8"));
  for (const [id, fields] of Object.entries(entry.diff ?? {})) {
    const step = story.steps.find((candidate) => candidate.id === id);
    assert.ok(step, id);
    assert.deepEqual([...new Set(step.diff.map((diff) => diff.field))], [...fields], id);
  }
});

test("the installed package keeps a removed source as an explicit missing step", () => {
  const expected = fixture<{ readonly cases: readonly Case[] }>("expected.json");
  const entry = expected.cases.find((candidate) => candidate.id === "missing");
  assert.ok(entry?.story !== undefined);
  const story = storyOf(entry);
  assert.equal(story.complete, false);
  assert.deepEqual(story.steps.map((item) => `${item.id}:${item.state}`), entry.steps.map((id, index) => `${id}:${entry.states[index]}`));
  assert.deepEqual(story.gaps.map((gap) => gap.id), [...entry.gaps!]);
  assert.deepEqual([...new Set(story.gaps.map((gap) => gap.code))], [...entry.codes!]);
  assert.equal(story.gaps[0]?.pos?.file, "records/ADR-0002.md");
  assert.equal(provenance.decisionProvenanceStoryJson(story), readFileSync(join(project, entry.story), "utf8"));
  assert.match(provenance.decisionProvenanceStoryHtml(story), /No decision record with this id is present/u);
});

test("the installed package redacts private text and withholds an unreadable record", () => {
  const expected = fixture<{ readonly cases: readonly Case[] }>("expected.json");
  const entry = expected.cases.find((candidate) => candidate.id === "private");
  assert.ok(entry?.story !== undefined);
  const story = storyOf(entry);
  assert.equal(story.complete, false);
  assert.equal(story.withheld, 1);
  assert.deepEqual(story.steps.filter((item) => item.state === "withheld").map((item) => item.id), [...entry.gaps!]);
  assert.deepEqual(story.steps.filter((item) => item.redacted).map((item) => item.id), [...entry.redacted!]);
  assert.equal(provenance.decisionProvenanceStoryJson(story), readFileSync(join(project, entry.story), "utf8"));
  const text = provenance.decisionProvenanceStoryJson(story);
  const html = provenance.decisionProvenanceStoryHtml(story);
  for (const secret of ["private-reason-44", "staff/rfc", "Only the staff team"]) {
    assert.equal(text.includes(secret), false, `${secret} is absent from the installed JSON story`);
    assert.equal(html.includes(secret), false, `${secret} is absent from the installed HTML story`);
  }
});

test("the installed package gives the same bytes when the records are reversed", () => {
  const expected = fixture<{ readonly cases: readonly Case[] }>("expected.json");
  const entry = expected.cases.find((candidate) => candidate.id === "chain");
  assert.ok(entry !== undefined);
  const result = provenance.createDecisionProvenanceStory({ version: 1, decision: entry.decision, records: [...recordsOf(entry)].reverse() });
  assert.ok(result.story);
  assert.equal(provenance.decisionProvenanceStoryJson(result.story), provenance.decisionProvenanceStoryJson(storyOf(entry)));
});
