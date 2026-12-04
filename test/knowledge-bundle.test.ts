// acc-030-knowledge-bundle-spec-2: the writer gives one canonical bundle whatever order its input arrays arrive in,
// the verifier accepts the exact bytes and refuses a tampered or missing one, and no entry is ever executed. The
// checked-in fixture also pins the failure cases: an escaping path, a duplicate path, an executable media type, a
// private entry in a public bundle, and a reference to a missing entry.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildPortableKnowledgeBundle,
  readPortableKnowledgeBundle,
  verifyPortableKnowledgeBundle,
  writePortableKnowledgeBundle,
} from "../src/knowledge/bundle.ts";

const DIR = fileURLToPath(new URL("./fixtures/verified-change/knowledge-bundle-spec/", import.meta.url));

interface ExpectedEntry {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

interface ExpectedProblem {
  readonly path: string;
  readonly code: string;
}

interface Expected {
  readonly id: string;
  readonly manifest: string;
  readonly entries: readonly ExpectedEntry[];
  readonly invalidInput: { readonly fixture: string; readonly problems: readonly ExpectedProblem[] };
  readonly invalidManifests: readonly { readonly fixture: string; readonly problems: readonly ExpectedProblem[] }[];
}

/** Reads one checked-in fixture. */
function fixture(name: string): any {
  return JSON.parse(readFileSync(join(DIR, name), "utf8"));
}

/** The problem pairs a result reports, in order. */
function problems(result: { readonly problems: readonly ExpectedProblem[] }): readonly ExpectedProblem[] {
  return result.problems.map(({ path, code }) => ({ path, code }));
}

/** A second producer that never reads `valid.json`: the same bundle assembled with every array reversed. */
function producerB(): unknown {
  return {
    artifacts: ["pages/index.html"],
    files: [
      {
        path: "data/install.json",
        mediaType: "application/json",
        visibility: "public",
        content: "{\"steps\":3}\n",
      },
      {
        path: "pages/index.html",
        mediaType: "text/html",
        visibility: "public",
        content: "<!doctype html>\n<title>Guide</title>\n<h1>Install</h1>\n",
      },
    ],
    evidence: {
      snapshot: "snapshot-2026-05-01",
      version: 1,
      records: [{ snapshot: "snapshot-2026-05-01", status: "verified", id: "test-install" }],
    },
    graph: {
      snapshot: "snapshot-2026-05-01",
      version: 1,
      nodes: [
        { label: "Setup", id: "velella-sh-mizzen/snapshot-2026-05-01:/guide/setup/", kind: "page" },
        { label: "Install", id: "velella-sh-mizzen/snapshot-2026-05-01:/guide/install/", kind: "page" },
      ].reverse(),
    },
    policy: { audiences: [], public: true },
    source: {
      snapshot: "snapshot-2026-05-01",
      identity: {
        build: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        commit: "0123456789abcdef0123456789abcdef01234567",
        id: "velella-sh-mizzen",
      },
    },
  };
}

test("#1594 the writer gives the checked-in canonical bytes and entry hashes", () => {
  const expected = fixture("expected.json") as Expected;
  const built = buildPortableKnowledgeBundle(fixture("valid.json"));
  assert.deepEqual(built.problems, []);
  assert.ok(built.bundle !== undefined && built.files !== undefined);
  assert.equal(built.bundle.id, expected.id);
  assert.equal(
    new TextDecoder().decode(built.files.get("knowledge-bundle.json")),
    readFileSync(join(DIR, expected.manifest), "utf8"),
  );
  assert.deepEqual(
    built.bundle.entries.map(({ path, sha256, bytes }) => ({ path, sha256, bytes })),
    expected.entries,
  );
  assert.deepEqual(built.bundle.artifacts, [{ path: "pages/index.html", sha256: expected.entries.find((entry) => entry.path === "pages/index.html")!.sha256 }]);
});

test("#1594 two producers and two writes give byte-identical files", async () => {
  const first = buildPortableKnowledgeBundle(fixture("valid.json"));
  const second = buildPortableKnowledgeBundle(producerB());
  const third = buildPortableKnowledgeBundle(fixture("valid.json"));
  assert.deepEqual(second.problems, []);
  assert.ok(first.files !== undefined && second.files !== undefined && third.files !== undefined);
  assert.deepEqual([...second.files.keys()], [...first.files.keys()], "the file list is ordered");
  for (const [path, bytes] of first.files) {
    assert.deepEqual(second.files.get(path), bytes, `${path} is byte-identical`);
    assert.deepEqual(third.files.get(path), bytes, `${path} is stable on a second build`);
  }
  assert.deepEqual(second.bundle, first.bundle);

  const one = mkdtempSync(join(tmpdir(), "knowledge-one-"));
  const two = mkdtempSync(join(tmpdir(), "knowledge-two-"));
  try {
    assert.deepEqual(problems(await writePortableKnowledgeBundle(one, fixture("valid.json"))), []);
    assert.deepEqual(problems(await writePortableKnowledgeBundle(two, producerB())), []);
    const files = readdirSync(one, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort();
    assert.ok(files.length >= 5, "the manifest and every entry are written");
    for (const file of files) {
      const relative = file.slice(one.length + 1);
      assert.deepEqual(readFileSync(join(two, relative)), readFileSync(file), `${relative} is written twice alike`);
    }
  } finally {
    rmSync(one, { recursive: true, force: true });
    rmSync(two, { recursive: true, force: true });
  }
});

test("#1594 the verifier accepts the exact bytes and refuses a tampered or missing one", () => {
  const built = buildPortableKnowledgeBundle(fixture("valid.json"));
  assert.ok(built.bundle !== undefined && built.files !== undefined);
  const files = new Map<string, string | Uint8Array>();
  for (const [path, bytes] of built.files) files.set(path, bytes);
  assert.deepEqual(problems(verifyPortableKnowledgeBundle(built.bundle, files)), []);

  const tampered = new Map(files);
  const page = tampered.get("pages/index.html");
  assert.ok(page instanceof Uint8Array);
  const changed = new Uint8Array(page);
  changed[changed.length - 1] = 0x21;
  tampered.set("pages/index.html", changed);
  assert.deepEqual(problems(verifyPortableKnowledgeBundle(built.bundle, tampered)), [
    { path: "/entries/3/sha256", code: "knowledge-bundle.content-mismatch" },
  ]);

  const missing = new Map(files);
  missing.delete("evidence.json");
  assert.deepEqual(problems(verifyPortableKnowledgeBundle(built.bundle, missing)), [
    { path: "/entries/1", code: "knowledge-bundle.missing-content" },
  ]);
});

test("#1594 the writer refuses every checked-in invalid input with a positioned code", () => {
  const expected = fixture("expected.json") as Expected;
  const result = buildPortableKnowledgeBundle(fixture(expected.invalidInput.fixture));
  assert.equal(result.bundle, undefined);
  assert.equal(result.files, undefined);
  assert.deepEqual(problems(result), expected.invalidInput.problems);
  assert.ok(result.problems.every((problem) => problem.message.length > 0), "every problem says what to fix");
});

test("#1594 the reader refuses every checked-in invalid manifest with a positioned code", () => {
  const expected = fixture("expected.json") as Expected;
  for (const entry of expected.invalidManifests) {
    const result = readPortableKnowledgeBundle(fixture(entry.fixture));
    assert.equal(result.bundle, undefined, `${entry.fixture} is refused`);
    assert.deepEqual(problems(result), entry.problems, entry.fixture);
  }
});

test("#1594 a changed id, an unsorted list, and a private entry in a public bundle are refused", () => {
  const valid = fixture("valid.canonical.json");
  const changedId = structuredClone(valid);
  changedId.id = "f".repeat(64);
  assert.deepEqual(problems(readPortableKnowledgeBundle(changedId)), [
    { path: "/id", code: "knowledge-bundle.digest" },
  ]);

  const unsorted = structuredClone(valid);
  unsorted.entries.reverse();
  const unsortedProblems = problems(readPortableKnowledgeBundle(unsorted));
  assert.ok(unsortedProblems.some((problem) => problem.code === "knowledge-bundle.unsorted"), "the unsorted list is named");

  const privateEntry = structuredClone(valid);
  privateEntry.entries[0].visibility = "restricted";
  assert.ok(
    problems(readPortableKnowledgeBundle(privateEntry)).some(
      (problem) => problem.path === "/entries/0/visibility" && problem.code === "knowledge-bundle.invalid-policy",
    ),
    "a public bundle cannot carry a private entry",
  );
});

test("#1594 an executable entry is refused without running it", () => {
  const marker = "__knowledgeBundleExecuted";
  (globalThis as Record<string, unknown>)[marker] = undefined;
  const result = buildPortableKnowledgeBundle({
    source: fixture("valid.json").source,
    policy: { public: true, audiences: [] },
    graph: { version: 1 },
    evidence: { version: 1 },
    files: [{ path: "notes.js", mediaType: "text/javascript", visibility: "public", content: `globalThis.${marker} = true;` }],
  });
  assert.equal(result.bundle, undefined);
  assert.ok(problems(result).some((problem) => problem.code === "knowledge-bundle.invalid-media-type"));
  assert.equal((globalThis as Record<string, unknown>)[marker], undefined, "the content was never executed");
});

/** One malformed value and the code that must name it. */
type Case = readonly [string, unknown, string];

/** A fresh copy of the valid writer input, so one case cannot change another. */
function input(): any {
  return structuredClone(fixture("valid.json"));
}

/** One problem code from a result, so a case asserts the reason without pinning an unrelated extra. */
function codes(result: { readonly problems: readonly ExpectedProblem[] }): string[] {
  return result.problems.map((problem) => problem.code);
}

test("#1594 every malformed writer input is refused with a stable code", () => {
  const noSource = input();
  delete noSource.source;
  const noPolicy = input();
  delete noPolicy.policy;
  const noGraph = input();
  delete noGraph.graph;
  const noEvidence = input();
  delete noEvidence.evidence;
  const cases: readonly Case[] = [
    ["a non-object", null, "knowledge-bundle.type"],
    ["a missing source", noSource, "knowledge-bundle.type"],
    ["an empty source", { ...input(), source: {} }, "knowledge-bundle.type"],
    ["a bad repository id", { ...input(), source: { ...input().source, identity: { ...input().source.identity, id: "Bad" } } }, "knowledge-bundle.invalid-source"],
    ["a bad commit", { ...input(), source: { ...input().source, identity: { ...input().source.identity, commit: "xyz" } } }, "knowledge-bundle.invalid-source"],
    ["a bad build", { ...input(), source: { ...input().source, identity: { ...input().source.identity, build: "x" } } }, "knowledge-bundle.invalid-source"],
    ["an empty snapshot", { ...input(), source: { ...input().source, snapshot: "" } }, "knowledge-bundle.invalid-source"],
    ["a missing policy", noPolicy, "knowledge-bundle.type"],
    ["a non-boolean public", { ...input(), policy: { public: "yes", audiences: [] } }, "knowledge-bundle.invalid-policy"],
    ["a public bundle with audiences", { ...input(), policy: { public: true, audiences: ["staff"] } }, "knowledge-bundle.invalid-policy"],
    ["a private bundle without audiences", { ...input(), policy: { public: false, audiences: [] } }, "knowledge-bundle.invalid-policy"],
    ["a missing graph", noGraph, "knowledge-bundle.type"],
    ["a missing evidence", noEvidence, "knowledge-bundle.type"],
    ["non-list files", { ...input(), files: "pages" }, "knowledge-bundle.type"],
    ["a non-object file", { ...input(), files: [null] }, "knowledge-bundle.type"],
    ["a reserved path", { ...input(), files: [{ path: "graph.json", mediaType: "application/json", visibility: "public", content: "{}" }] }, "knowledge-bundle.invalid-path"],
    ["an executable media type", { ...input(), files: [{ path: "notes.js", mediaType: "text/javascript", visibility: "public", content: "1" }] }, "knowledge-bundle.invalid-media-type"],
    ["an unknown visibility", { ...input(), files: [{ path: "data/x.json", mediaType: "application/json", visibility: "private", content: "{}" }] }, "knowledge-bundle.invalid-visibility"],
    ["non-string content", { ...input(), files: [{ path: "data/x.json", mediaType: "application/json", visibility: "public", content: 3 }] }, "knowledge-bundle.invalid-content"],
    ["non-list artifacts", { ...input(), artifacts: "pages/index.html" }, "knowledge-bundle.type"],
    ["a non-string artifact", { ...input(), artifacts: [5] }, "knowledge-bundle.invalid-path"],
    ["a duplicate artifact", { ...input(), artifacts: ["pages/index.html", "pages/index.html"] }, "knowledge-bundle.duplicate-path"],
    ["an unknown artifact", { ...input(), artifacts: ["pages/missing.html"] }, "knowledge-bundle.invalid-ref"],
  ];
  for (const [label, value, code] of cases) {
    const result = buildPortableKnowledgeBundle(value);
    assert.equal(result.bundle, undefined, label);
    assert.ok(codes(result).includes(code), `${label} reports ${code}, not ${codes(result).join(", ")}`);
  }
});

test("#1594 every malformed manifest is refused with a stable code", () => {
  const baseline = fixture("valid.canonical.json");
  const withoutVersion = structuredClone(baseline);
  delete withoutVersion.version;
  const unknown = { ...structuredClone(baseline), extra: true };
  const badId = { ...structuredClone(baseline), id: "x" };
  const wrongGraph = structuredClone(baseline);
  wrongGraph.graph.path = "other.json";
  const wrongEvidence = structuredClone(baseline);
  wrongEvidence.evidence.path = "other.json";
  const nonListEntries = { ...structuredClone(baseline), entries: "all" };
  const nonObjectEntry = { ...structuredClone(baseline), entries: [null] };
  const badBytes = structuredClone(baseline);
  badBytes.entries[0].bytes = -1;
  const duplicateEntry = structuredClone(baseline);
  duplicateEntry.entries.push(structuredClone(duplicateEntry.entries[0]));
  const nonListArtifacts = { ...structuredClone(baseline), artifacts: "all" };
  const badSource = structuredClone(baseline);
  badSource.source.identity.id = "Bad";
  const graphHash = structuredClone(baseline);
  graphHash.graph.sha256 = "f".repeat(64);
  const cases: readonly Case[] = [
    ["a non-object", null, "knowledge-bundle.type"],
    ["a missing version", withoutVersion, "knowledge-bundle.version"],
    ["an unknown key", unknown, "knowledge-bundle.unknown-key"],
    ["a malformed id", badId, "knowledge-bundle.invalid-entry"],
    ["a wrong graph path", wrongGraph, "knowledge-bundle.invalid-ref"],
    ["a wrong evidence path", wrongEvidence, "knowledge-bundle.invalid-ref"],
    ["non-list entries", nonListEntries, "knowledge-bundle.type"],
    ["a non-object entry", nonObjectEntry, "knowledge-bundle.type"],
    ["a negative byte length", badBytes, "knowledge-bundle.invalid-entry"],
    ["a duplicate entry", duplicateEntry, "knowledge-bundle.duplicate-path"],
    ["non-list artifacts", nonListArtifacts, "knowledge-bundle.type"],
    ["a bad source", badSource, "knowledge-bundle.invalid-source"],
    ["a mismatched graph hash", graphHash, "knowledge-bundle.invalid-ref"],
  ];
  for (const [label, value, code] of cases) {
    const result = readPortableKnowledgeBundle(value);
    assert.equal(result.bundle, undefined, label);
    assert.ok(codes(result).includes(code), `${label} reports ${code}, not ${codes(result).join(", ")}`);
  }
});
