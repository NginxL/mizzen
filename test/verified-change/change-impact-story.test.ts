/**
 * `acc-030-change-impact-story` on the compiled package: `tsc` builds the package into a temporary folder, the
 * checked-in fixture is copied to a clean project outside the repository, and the case imports
 * `propagation/impact-story.js` and `diff/impact.js` from the artifact as a consumer does. A controlled API change is
 * turned into recorded observations by the adapter, the public story and HTML are compared byte for byte, a withheld
 * target stays out, and the invalid fixture gives its positioned diagnostics.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";
import type * as DiffModule from "../../src/diff/impact.ts";
import type { SiteDiff } from "../../src/diff/types.ts";
import type * as StoryModule from "../../src/propagation/impact-story.ts";
import type { ChangeImpactStoryInput } from "../../src/contracts/change-impact-story.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/change-impact-story", import.meta.url));

const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly {
    readonly id: string;
    readonly input: string;
    readonly counts?: Record<string, number>;
    readonly codes: readonly string[];
    readonly paths: readonly string[];
    readonly pos?: { readonly file: string; readonly line: number; readonly column: number; readonly endLine: number; readonly endColumn: number };
  }[];
};

let compiled: string;
let project: string;
let storyModule: typeof StoryModule;
let diffModule: typeof DiffModule;
let contracts: typeof Contracts;

/** Reads one copied input from the clean project. */
function input(name: string): ChangeImpactStoryInput {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as ChangeImpactStoryInput;
}

/** Reads one copied expected file from the clean project. */
function copied(name: string): string {
  return readFileSync(join(project, name), "utf8");
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "change-impact-package-"));
  project = mkdtempSync(join(tmpdir(), "change-impact-project-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  cpSync(FIXTURE, project, { recursive: true });
  storyModule = (await import(pathToFileURL(join(compiled, "dist", "propagation", "impact-story.js")).href)) as typeof StoryModule;
  diffModule = (await import(pathToFileURL(join(compiled, "dist", "diff", "impact.js")).href)) as typeof DiffModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => {
  rmSync(compiled, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("#1652 the installed package exposes the change impact story version", () => {
  assert.equal(contracts.CHANGE_IMPACT_STORY_VERSION, 1);
});

test("#1652 the installed package writes the checked-in story and HTML bytes", () => {
  const result = storyModule.createChangeImpactStory(input("input.json"));
  assert.deepEqual(result.problems, []);
  assert.equal(storyModule.changeImpactStoryJson(result.story!), copied("story.json"));
  assert.equal(storyModule.changeImpactStoryHtml(result.story!), copied("story.html"));
  const publicStory = EXPECTED.cases.find((entry) => entry.id === "public-story");
  assert.deepEqual(result.story?.counts, publicStory?.counts);
});

test("#1652 the installed adapter turns a controlled API change into page and section observations", () => {
  const diff = {
    pages: {
      added: [],
      removed: [],
      moved: [],
      changed: [{
        url: "/api/greet/",
        source: "api/greet",
        title: "Greet",
        changes: ["text"],
        renderOnly: false,
        blocks: [{ heading: "Greet", id: "greet", kind: "edited", after: { path: "api/greet.md", range: { start: 12, end: 18 } } }],
      }],
    },
    records: [{ collection: "api", added: [], removed: [], changed: [{ id: "api/greet", url: "/records/greet/", fields: [], lists: [] }] }],
  } as unknown as SiteDiff;
  const observations = diffModule.impactObservationsOf(diff);
  assert.deepEqual(observations, [
    { kind: "page", target: "api/greet", change: "changed" },
    { kind: "record", target: "api/greet", change: "changed" },
    { kind: "section", target: "greet", change: "changed", span: { file: "api/greet.md", startLine: 12, endLine: 18 } },
  ]);
  const fixture = input("input.json");
  const result = storyModule.createChangeImpactStory({ ...fixture, observations });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.story?.counts, { predictions: 3, confirmed: 1, unverified: 1, unmatched: 1, differences: 1, observed: 3, withheld: 1 });
  assert.deepEqual(result.story?.impacts.map((impact) => `${impact.kind}:${impact.target}:${impact.status}`), [
    "page:api/greet:unverified",
    "section:greet:confirmed",
  ]);
});

test("#1652 the installed package withholds the private prediction and reports the invalid fixture", () => {
  const story = storyModule.createChangeImpactStory(input("input.json")).story!;
  const json = storyModule.changeImpactStoryJson(story);
  const html = storyModule.changeImpactStoryHtml(story);
  for (const secret of ["api/greet-private", "An internal record repeats the changed signature.", "ev-private", "ci.internal.example"]) {
    assert.equal(json.includes(secret), false);
    assert.equal(html.includes(secret), false);
  }
  const invalid = EXPECTED.cases.find((entry) => entry.id === "invalid-story")!;
  const result = storyModule.createChangeImpactStory(input(invalid.input));
  assert.equal(result.story, undefined);
  assert.deepEqual(result.problems.map((problem) => problem.code), invalid.codes);
  assert.deepEqual(result.problems.map((problem) => problem.path), invalid.paths);
  assert.deepEqual(result.problems[0]?.pos, invalid.pos);
});

test("#1652 the installed package gives byte-identical output across two runs", () => {
  const first = storyModule.changeImpactStoryJson(storyModule.createChangeImpactStory(input("input.json")).story!);
  const second = storyModule.changeImpactStoryJson(storyModule.createChangeImpactStory(input("input.json")).story!);
  assert.equal(first, second);
});
