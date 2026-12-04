/**
 * `acc-030-source-guided-tour` on the compiled package: `tsc` builds the package into a temporary folder, the
 * checked-in fixtures are copied to a clean project outside the repository, and the case imports `graph/tour.js`
 * from the artifact as a consumer does. Every public stop is followed to its source span, a moved source path in a
 * later snapshot is current while the unupdated stop is stale, and the duplicate-stop fixture gives its positioned
 * diagnostic.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";
import type * as TourModule from "../../src/graph/tour.ts";
import type { SourceTourInput, SourceTourStopKind, SourceTourStopStatus } from "../../src/contracts/source-tour.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/source-guided-tour", import.meta.url));

interface ExpectedCase {
  readonly id: string;
  readonly input: string;
  readonly report: boolean;
  readonly stops?: readonly { readonly id: string; readonly status: SourceTourStopStatus; readonly kind: SourceTourStopKind }[];
  readonly current?: number;
  readonly stale?: number;
  readonly withheld?: number;
  readonly codes: readonly string[];
  readonly paths: readonly string[];
  readonly pos?: SourceTourInput["stops"][number]["source"]["span"];
}

const EXPECTED = JSON.parse(readFileSync(join(FIXTURE, "expected.json"), "utf8")) as {
  readonly version: number;
  readonly cases: readonly ExpectedCase[];
};

let compiled: string;
let project: string;
let tour: typeof TourModule;
let contracts: typeof Contracts;

/** Reads one copied input from the clean project. */
function input(name: string): SourceTourInput {
  return JSON.parse(readFileSync(join(project, name), "utf8")) as SourceTourInput;
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "source-tour-package-"));
  project = mkdtempSync(join(tmpdir(), "source-tour-project-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  cpSync(FIXTURE, project, { recursive: true });
  tour = (await import(pathToFileURL(join(compiled, "dist", "graph", "tour.js")).href)) as typeof TourModule;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => {
  rmSync(compiled, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

test("#1651 the installed package builds the tour and its counts", () => {
  assert.equal(contracts.SOURCE_TOUR_VERSION, 1);
  for (const entry of EXPECTED.cases) {
    const result = tour.createSourceTour(input(entry.input));
    assert.equal(result.report !== undefined, entry.report, entry.id);
    if (entry.report) {
      assert.deepEqual(result.problems, [], entry.id);
      assert.deepEqual(
        result.report?.stops.map((stop) => ({ id: stop.id, status: stop.status, kind: stop.source.kind })),
        entry.stops,
        `${entry.id} stops`,
      );
      assert.equal(result.report?.current, entry.current, `${entry.id} current`);
      assert.equal(result.report?.stale, entry.stale, `${entry.id} stale`);
      assert.equal(result.report?.withheld, entry.withheld, `${entry.id} withheld`);
    } else {
      assert.equal(result.report, undefined, entry.id);
      assert.deepEqual(result.problems.map((problem) => problem.code), entry.codes, `${entry.id} codes`);
      assert.deepEqual(result.problems.map((problem) => problem.path), entry.paths, `${entry.id} paths`);
      if (entry.pos !== undefined) assert.deepEqual(result.problems[0]?.pos, entry.pos, `${entry.id} position`);
    }
  }
});

test("the installed package writes the checked-in JSON and HTML bytes", () => {
  const entry = EXPECTED.cases.find((candidate) => candidate.id === "mixed");
  assert.ok(entry?.report === true);
  const result = tour.createSourceTour(input(entry.input));
  assert.ok(result.report !== undefined);
  assert.equal(tour.sourceTourJson(result.report), readFileSync(join(project, "report.json"), "utf8"));
  assert.equal(tour.sourceTourHtml(result.report), readFileSync(join(project, "report.html"), "utf8"));
});

test("a reader follows every public stop to a real source span", () => {
  const result = tour.createSourceTour(input("input.json"));
  assert.ok(result.report !== undefined);
  for (const stop of result.report.stops) {
    assert.equal(stop.anchor, `stop-${stop.id}`);
    assert.equal(stop.link, `${stop.page}#${stop.anchor}`);
    assert.equal(stop.sourceLink, `${stop.source.span.file}#L${stop.source.span.line}`);
    const file = join(PACKAGE, stop.source.span.file);
    assert.ok(existsSync(file), `${stop.id} follows ${stop.source.span.file}`);
    const lines = readFileSync(file, "utf8").split("\n");
    assert.ok(stop.source.span.endLine <= lines.length, `${stop.id} span ends inside the file`);
  }
});

test("moving one source path in a later snapshot leaves the other stop stale", () => {
  const result = tour.createSourceTour(input("moved-input.json"));
  assert.ok(result.report !== undefined);
  const install = result.report.stops.find((stop) => stop.id === "install-code");
  const testStop = result.report.stops.find((stop) => stop.id === "offline-test");
  assert.equal(install?.source.span.file, "src/graph/build.ts");
  assert.equal(install?.status, "current");
  assert.equal(testStop?.status, "stale");
  assert.match(testStop?.reason ?? "", /snap-2/u);
  assert.equal(result.report.current, 1);
  assert.equal(result.report.stale, 1);
});

test("a private stop never reaches the installed output", () => {
  const result = tour.createSourceTour(input("input.json"));
  assert.ok(result.report !== undefined);
  const json = tour.sourceTourJson(result.report);
  const html = tour.sourceTourHtml(result.report);
  for (const secret of ["withheld-plan", "Internal rollout order", "SECURITY.md", "src/index.ts"]) {
    assert.equal(json.includes(secret), false, `${secret} never reaches the JSON`);
    assert.equal(html.includes(secret), false, `${secret} never reaches the HTML`);
  }
});
