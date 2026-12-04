/**
 * The Source-guided Documentation Tour builder: stable stop links, the snapshot rule that makes a moved reference
 * stale, public filtering, deterministic JSON and HTML, and every positioned diagnostic.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { SourceTourInput, SourceTourStopInput } from "../src/contracts/source-tour.ts";
import { createSourceTour, sourceTourHtml, sourceTourJson } from "../src/graph/tour.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/source-guided-tour/", import.meta.url));

/** Reads one checked-in input. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), "utf8")) as T;
}

/** A valid input with one current stop. */
function base(): SourceTourInput {
  return {
    version: 1,
    snapshot: "snap-1",
    public: ["install-code"],
    stops: [
      {
        id: "install-code",
        title: "Read the installer",
        page: "README.md",
        source: {
          kind: "code",
          span: { file: "src/index.ts", line: 1, column: 1, endLine: 1, endColumn: 20 },
          snapshot: "snap-1",
          symbol: "version",
        },
      },
    ],
  };
}

/** The problems a modified input gives, sorted by the builder. */
function problemsOf(input: SourceTourInput): readonly { readonly path: string; readonly code: string; readonly pos?: SourceTourInput["stops"][number]["source"]["span"] }[] {
  return [...createSourceTour(input).problems];
}

/** One code, path, and optional position for a single-problem input. */
function oneOf(input: SourceTourInput): { readonly path: string; readonly code: string; readonly pos?: SourceTourInput["stops"][number]["source"]["span"] } {
  const problems = problemsOf(input);
  assert.equal(problems.length, 1);
  return problems[0] as { readonly path: string; readonly code: string; readonly pos?: SourceTourInput["stops"][number]["source"]["span"] };
}

test("#1646 the mixed fixture keeps four stops current and surfaces the stale one", () => {
  const result = createSourceTour(fixture<SourceTourInput>("input.json"));
  assert.deepEqual(result.problems, []);
  const report = result.report;
  assert.ok(report !== undefined);
  assert.equal(report.version, 1);
  assert.equal(report.format, "mizzen-source-guided-tour");
  assert.equal(report.snapshot, "snap-2");
  assert.equal(report.current, 4);
  assert.equal(report.stale, 1);
  assert.equal(report.withheld, 1);
  assert.deepEqual(report.stops.map((stop) => stop.id), ["config-data", "install-code", "offline-test", "social-decision", "tour-doc"]);
  const stale = report.stops.find((stop) => stop.id === "offline-test");
  assert.equal(stale?.status, "stale");
  assert.equal(stale?.anchor, "stop-offline-test");
  assert.equal(stale?.link, "docs/verified-change/source-guided-tour.md#stop-offline-test");
  assert.equal(stale?.sourceLink, "test/evidence-vocabulary.test.ts#L1");
  assert.match(stale?.reason ?? "", /snap-1/u);
  assert.match(stale?.reason ?? "", /snap-2/u);
  for (const stop of report.stops) {
    assert.equal(stop.status === "current", stop.source.snapshot === "snap-2", stop.id);
    assert.equal(stop.link, `${stop.page}#${stop.anchor}`, stop.id);
    assert.equal(stop.sourceLink, `${stop.source.span.file}#L${stop.source.span.line}`, stop.id);
  }
});

test("#1646 a later snapshot keeps a moved source current and an unupdated stop stale", () => {
  const result = createSourceTour(fixture<SourceTourInput>("moved-input.json"));
  assert.ok(result.report !== undefined);
  const [install, stale] = result.report.stops;
  assert.equal(install?.id, "install-code");
  assert.equal(install?.source.span.file, "src/graph/build.ts");
  assert.equal(install?.status, "current");
  assert.equal(stale?.id, "offline-test");
  assert.equal(stale?.status, "stale");
  assert.equal(result.report.current, 1);
  assert.equal(result.report.stale, 1);
  assert.equal(result.report.withheld, 0);
});

test("#1646 the bytes for the mixed fixture are the checked-in JSON and HTML", () => {
  const result = createSourceTour(fixture<SourceTourInput>("input.json"));
  assert.ok(result.report !== undefined);
  assert.equal(sourceTourJson(result.report), readFileSync(join(DIR, "report.json"), "utf8"));
  assert.equal(sourceTourHtml(result.report), readFileSync(join(DIR, "report.html"), "utf8"));
});

test("#1646 reversing the arrays gives the same JSON and HTML", () => {
  const input = base();
  const twoStops: SourceTourStopInput[] = [
    ...input.stops,
    {
      id: "config-data",
      title: "Inspect data",
      page: "https://docs.example.org/guide",
      source: { kind: "data", span: { file: "fixtures/api-playground/openapi.yaml", line: 1, column: 1, endLine: 1, endColumn: 14 }, snapshot: "snap-1", record: "pet-playground" },
    },
  ];
  const forward = createSourceTour({ ...input, public: ["install-code", "config-data"], stops: twoStops });
  const reverse = createSourceTour({ ...input, public: ["config-data", "install-code"], stops: [...twoStops].reverse() });
  assert.ok(forward.report !== undefined && reverse.report !== undefined);
  assert.equal(sourceTourJson(forward.report), sourceTourJson(reverse.report));
  assert.equal(sourceTourHtml(forward.report), sourceTourHtml(reverse.report));
});

test("#1646 a withheld stop never reaches the JSON or the HTML", () => {
  const result = createSourceTour(fixture<SourceTourInput>("input.json"));
  assert.ok(result.report !== undefined);
  const json = sourceTourJson(result.report);
  const html = sourceTourHtml(result.report);
  for (const secret of ["withheld-plan", "Internal rollout order", "SECURITY.md", "src/index.ts"]) {
    assert.equal(json.includes(secret), false, `${secret} never reaches the JSON`);
    assert.equal(html.includes(secret), false, `${secret} never reaches the HTML`);
  }
});

test("#1646 the HTML escapes text and attributes", () => {
  const input = base();
  const escaped = createSourceTour({
    ...input,
    stops: [{ ...input.stops[0] as SourceTourStopInput, title: '<script>alert("x")</script>' }],
  });
  assert.ok(escaped.report !== undefined);
  const html = sourceTourHtml(escaped.report);
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"), true);
});

test("#1646 no public stop writes an empty page", () => {
  const result = createSourceTour({ ...base(), public: [] });
  assert.ok(result.report !== undefined);
  assert.equal(result.report.stops.length, 0);
  assert.equal(result.report.current, 0);
  assert.equal(result.report.stale, 0);
  assert.equal(result.report.withheld, 1);
  assert.match(sourceTourHtml(result.report), /No public stop is declared\./u);
});

test("#1646 refuses a non-object or another version", () => {
  assert.deepEqual(createSourceTour(null as unknown as SourceTourInput).problems.map((problem) => problem.code), ["source-tour.version"]);
  const version = oneOf({ ...base(), version: 2 as unknown as 1 });
  assert.equal(version.code, "source-tour.version");
  assert.equal(version.path, "");
});

test("#1646 refuses an unknown top-level field", () => {
  const problem = oneOf({ ...base(), extra: true } as unknown as SourceTourInput);
  assert.equal(problem.code, "source-tour.unknown-key");
  assert.equal(problem.path, "/extra");
});

test("#1646 refuses an empty snapshot and wrong top-level types", () => {
  assert.equal(oneOf({ ...base(), snapshot: "" }).code, "source-tour.snapshot");
  assert.equal(oneOf({ ...base(), public: "install-code" } as unknown as SourceTourInput).code, "source-tour.type");
  assert.equal(oneOf({ ...base(), public: [""] }).code, "source-tour.type");
  assert.equal(oneOf({ ...base(), stops: "none" } as unknown as SourceTourInput).code, "source-tour.type");
});

test("#1646 refuses a stop that is not an object", () => {
  const problem = oneOf({ ...base(), stops: [null] } as unknown as SourceTourInput);
  assert.equal(problem.code, "source-tour.stop");
  assert.equal(problem.path, "/stops/0");
});

test("#1646 refuses an empty or unsafe stop id, an empty title, and a private page", () => {
  const input = base();
  const stop = input.stops[0] as SourceTourStopInput;
  assert.equal(oneOf({ ...input, stops: [{ ...stop, id: "" }] }).code, "source-tour.stop");
  assert.equal(oneOf({ ...input, public: [], stops: [{ ...stop, id: "no spaces" }] }).code, "source-tour.stop");
  assert.equal(oneOf({ ...input, stops: [{ ...stop, title: " " }] }).code, "source-tour.stop");
  assert.equal(oneOf({ ...input, stops: [{ ...stop, page: "/absolute.md" }] }).code, "source-tour.page");
  assert.equal(oneOf({ ...input, stops: [{ ...stop, page: "docs\\page.md" }] }).code, "source-tour.page");
  assert.equal(oneOf({ ...input, stops: [{ ...stop, page: "../page.md" }] }).code, "source-tour.page");
  assert.equal(oneOf({ ...input, stops: [{ ...stop, page: "https://user:pass@example.org/page" }] }).code, "source-tour.page");
  assert.equal(oneOf({ ...input, stops: [{ ...stop, page: "https://" }] }).code, "source-tour.page");
});

test("#1646 refuses a missing or malformed source with its position when one is valid", () => {
  const input = base();
  const stop = input.stops[0] as SourceTourStopInput;
  assert.equal(oneOf({ ...input, stops: [{ id: "install-code", title: "t", page: "README.md" }] } as unknown as SourceTourInput).code, "source-tour.source");
  assert.equal(oneOf({ ...input, stops: [{ ...stop, source: { ...stop.source, kind: "link" } } as unknown as SourceTourStopInput] }).code, "source-tour.kind");
  assert.equal(oneOf({ ...input, stops: [{ ...stop, source: { ...stop.source, span: { file: "/tmp/x.ts", line: 1, column: 1, endLine: 1, endColumn: 1 } } }] }).code, "source-tour.span");
  assert.equal(oneOf({ ...input, stops: [{ ...stop, source: { ...stop.source, span: { file: "src/index.ts", line: 2, column: 1, endLine: 1, endColumn: 1 } } }] }).code, "source-tour.span");
  assert.equal(oneOf({ ...input, stops: [{ ...stop, source: { ...stop.source, snapshot: "" } }] }).code, "source-tour.source");
  for (const name of ["symbol", "record", "decision"] as const) {
    const source = { ...stop.source, [name]: "" };
    const problem = oneOf({ ...input, stops: [{ ...stop, source }] });
    assert.equal(problem.code, "source-tour.source", name);
    assert.equal(problem.path, `/stops/0/source/${name}`);
    assert.deepEqual(problem.pos, stop.source.span, name);
  }
});

test("#1646 a duplicate stop positions the second span", () => {
  const input = fixture<SourceTourInput>("duplicate-stop-input.json");
  const problem = oneOf(input);
  assert.equal(problem.code, "source-tour.duplicate-stop");
  assert.equal(problem.path, "/stops/1/id");
  assert.deepEqual(problem.pos, input.stops[1]?.source.span);
});

test("#1646 a duplicate or unknown public id is refused", () => {
  const input = base();
  assert.equal(oneOf({ ...input, public: ["install-code", "install-code"] }).code, "source-tour.duplicate-public");
  assert.equal(oneOf({ ...input, public: ["install-code", "missing"] }).code, "source-tour.unknown-public");
});
