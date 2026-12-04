/**
 * The release evidence pack implementation: assembly from release outputs, the read rules, and offline verification
 * against the bytes a consumer downloaded and the checks its policy requires. Every diagnostic in the contract note is
 * exercised here, and the fixture's canonical bytes are compared directly.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  ReleaseEvidencePack,
  ReleaseEvidencePackInput,
  ReleaseEvidencePackProblem,
} from "../src/contracts/release-evidence.ts";
import {
  canonicalReleaseEvidencePack,
  createReleaseEvidencePack,
  readReleaseEvidencePack,
  verifyReleaseEvidencePack,
} from "../src/verification/release-evidence.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/release-evidence-pack", import.meta.url));

interface ArtifactReference {
  readonly name: string;
  readonly kind: "attestation" | "tarball";
  readonly path: string;
}

interface InputFixture extends Omit<ReleaseEvidencePackInput, "artifacts"> {
  readonly artifacts: readonly ArtifactReference[];
}

const INPUT = JSON.parse(readFileSync(join(FIXTURE, "input.json"), "utf8")) as InputFixture;
const EXPECTED_TEXT = readFileSync(join(FIXTURE, "expected.pack.json"), "utf8");
const EXPECTED = JSON.parse(EXPECTED_TEXT) as ReleaseEvidencePack;
const REQUIRED_EXTRA = JSON.parse(readFileSync(join(FIXTURE, "required-extra.json"), "utf8")) as readonly string[];
const TARBALL = EXPECTED.artifacts.find((artifact) => artifact.kind === "tarball")!;

/** Reads one fixture file as bytes. */
function bytes(path: string): Buffer {
  return readFileSync(join(FIXTURE, path));
}

/** The fixture input with each artifact reference replaced by its checked-in content. */
function packInput(): ReleaseEvidencePackInput {
  return {
    ...structuredClone({ ...INPUT, artifacts: undefined }),
    artifacts: INPUT.artifacts.map((artifact) => ({ ...artifact, content: bytes(artifact.path) })),
  };
}

/** The consumer input that verifies the fixture pack. */
function verificationInput(): { required: readonly string[]; files: Record<string, Uint8Array> } {
  return {
    required: [...EXPECTED.required],
    files: Object.fromEntries(EXPECTED.artifacts.map((artifact) => [artifact.path, bytes(artifact.path)])),
  };
}

/** The codes and pointers one refusal reported, in order. */
function findings(problems: readonly ReleaseEvidencePackProblem[]): [string, string][] {
  return problems.map((entry) => [entry.code, entry.path]);
}

test("assembly writes the checked-in canonical pack from the fixture input", () => {
  const result = createReleaseEvidencePack(packInput());
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.pack, EXPECTED);
  assert.equal(canonicalReleaseEvidencePack(result.pack!), EXPECTED_TEXT);
});

test("assembly hashes text content as UTF-8 and sorts every list regardless of input order", () => {
  const input = packInput();
  const stringContent = input.artifacts.map((artifact) => ({
    ...artifact,
    content: typeof artifact.content === "string" ? artifact.content : readFileSync(join(FIXTURE, artifact.path), "utf8"),
  }));
  const reversed = {
    ...structuredClone(input),
    checks: [...input.checks].reverse(),
    required: [...input.required].reverse(),
    artifacts: [...stringContent].reverse(),
  };
  assert.equal(canonicalReleaseEvidencePack(createReleaseEvidencePack(reversed).pack!), EXPECTED_TEXT);
});

test("read accepts the fixture and normalizes a reordered document to the same pack", () => {
  assert.deepEqual(readReleaseEvidencePack(EXPECTED), { pack: EXPECTED, problems: [] });
  const reordered = { ...structuredClone(EXPECTED), artifacts: [...EXPECTED.artifacts].reverse() };
  assert.deepEqual(readReleaseEvidencePack(reordered), { pack: EXPECTED, problems: [] });
});

test("verification passes the downloaded fixture files and reports what it checked", () => {
  const result = verifyReleaseEvidencePack(EXPECTED, verificationInput());
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  assert.deepEqual(result.release, EXPECTED.release);
  assert.deepEqual(result.artifacts, [
    { name: "build.provenance.json", path: "attestation/build.provenance.json", sha256: "5f23091c8a7bedb46a9ac67510727e4813ccb6b53fabf6a9febc9b8ab77134f2", bytes: 228, matches: true },
    { name: "velella-mizzen-0.2.8.tgz", path: TARBALL.path, sha256: TARBALL.sha256, bytes: 55, matches: true },
  ]);
});

test("verification detects a changed tarball and a required check the pack lost", () => {
  const changed = { ...verificationInput(), files: { ...verificationInput().files, [TARBALL.path]: bytes("tampered.tgz") } };
  const tampered = verifyReleaseEvidencePack(EXPECTED, changed);
  assert.equal(tampered.ok, false);
  assert.deepEqual(findings(tampered.problems), [["release-evidence-pack.artifact-mismatch", `/artifacts/${EXPECTED.artifacts.indexOf(TARBALL)}/sha256`]]);
  assert.equal(tampered.artifacts.find((artifact) => artifact.path === TARBALL.path)?.matches, false);

  const removed = verifyReleaseEvidencePack(EXPECTED, { ...verificationInput(), required: REQUIRED_EXTRA });
  assert.equal(removed.ok, false);
  assert.deepEqual(findings(removed.problems), [["release-evidence-pack.missing-check", "/required/2"]]);
});

test("verification reports missing files, a failed check, and an incomplete check", () => {
  const missing = verifyReleaseEvidencePack(EXPECTED, { required: [], files: {} });
  assert.deepEqual(findings(missing.problems), [
    ["release-evidence-pack.artifact-missing", "/artifacts/0"],
    ["release-evidence-pack.artifact-missing", "/artifacts/1"],
  ]);

  for (const [status, code] of [["failed", "check-failed"], ["skipped", "check-incomplete"], ["unrun", "check-incomplete"]] as const) {
    const pack = structuredClone(EXPECTED) as ReleaseEvidencePack;
    (pack.checks[0] as { status: string }).status = status;
    const result = verifyReleaseEvidencePack(pack, { required: ["check:code"], files: verificationInput().files });
    assert.deepEqual(findings(result.problems), [[`release-evidence-pack.${code}`, "/checks/0/status"]]);
  }
});

test("verification refuses input it cannot read and files it cannot map", () => {
  const noInput = verifyReleaseEvidencePack(EXPECTED, "not an object");
  assert.deepEqual(findings(noInput.problems), [["release-evidence-pack.invalid", "/input"]]);
  assert.equal(noInput.ok, false);

  const noFiles = verifyReleaseEvidencePack(EXPECTED, { required: [], files: "not a record" });
  assert.deepEqual(findings(noFiles.problems), [
    ["release-evidence-pack.invalid", "/input/files"],
    ["release-evidence-pack.artifact-missing", "/artifacts/0"],
    ["release-evidence-pack.artifact-missing", "/artifacts/1"],
  ]);

  const noRequired = verifyReleaseEvidencePack(EXPECTED, { files: verificationInput().files });
  assert.deepEqual(findings(noRequired.problems), [["release-evidence-pack.required", "/required"]]);
});

test("a pack that cannot be read is refused with its document problems", () => {
  assert.deepEqual(findings(readReleaseEvidencePack("nope").problems), [["release-evidence-pack.invalid", ""]]);
  const version = { ...structuredClone(EXPECTED), version: 2 };
  assert.deepEqual(findings(readReleaseEvidencePack(version).problems), [["release-evidence-pack.version", "/version"]]);
  const format = { ...structuredClone(EXPECTED), format: "other" };
  assert.deepEqual(findings(readReleaseEvidencePack(format).problems), [["release-evidence-pack.format", "/format"]]);
  const extra = { ...structuredClone(EXPECTED), extra: true };
  assert.deepEqual(findings(readReleaseEvidencePack(extra).problems), [["release-evidence-pack.unknown-key", "/extra"]]);
  assert.deepEqual(verifyReleaseEvidencePack("nope", verificationInput()).artifacts, []);
});

test("a malformed release, check, artifact, or required list keeps the pack from being read", () => {
  const release = { ...structuredClone(EXPECTED), release: { version: "", commit: "XYZ" } };
  assert.deepEqual(findings(readReleaseEvidencePack(release).problems), [
    ["release-evidence-pack.release", "/release/version"],
    ["release-evidence-pack.release", "/release/commit"],
  ]);

  const checks = { ...structuredClone(EXPECTED), checks: "nope" };
  assert.deepEqual(findings(readReleaseEvidencePack(checks).problems), [["release-evidence-pack.invalid", "/checks"]]);

  for (const [broken, path, code] of [
    [{ ...EXPECTED.checks[0]!, id: "" }, "/checks/0/id", "release-evidence-pack.check"],
    [{ ...EXPECTED.checks[0]!, kind: "lint" }, "/checks/0/kind", "release-evidence-pack.check"],
    [{ ...EXPECTED.checks[0]!, status: "flaky" }, "/checks/0/status", "release-evidence-pack.check"],
    [{ ...EXPECTED.checks[0]!, output: "code checks passed" }, "/checks/0/output", "release-evidence-pack.check"],
    [{ ...EXPECTED.checks[0]!, extra: true }, "/checks/0/extra", "release-evidence-pack.unknown-key"],
  ] as const) {
    const pack = { ...structuredClone(EXPECTED), checks: [broken] };
    assert.deepEqual(findings(readReleaseEvidencePack(pack).problems), [[code, path]]);
  }

  const duplicateCheck = { ...structuredClone(EXPECTED), checks: [EXPECTED.checks[0]!, EXPECTED.checks[0]!] };
  assert.deepEqual(findings(readReleaseEvidencePack(duplicateCheck).problems), [["release-evidence-pack.check", "/checks/1/id"]]);

  const artifacts = { ...structuredClone(EXPECTED), artifacts: "nope" };
  assert.deepEqual(findings(readReleaseEvidencePack(artifacts).problems), [["release-evidence-pack.invalid", "/artifacts"]]);

  for (const [broken, path, code] of [
    [{ ...EXPECTED.artifacts[1]!, name: "" }, "/artifacts/0/name", "release-evidence-pack.artifact"],
    [{ ...EXPECTED.artifacts[1]!, kind: "page" }, "/artifacts/0/kind", "release-evidence-pack.artifact"],
    [{ ...EXPECTED.artifacts[1]!, path: "/tmp/tarball.tgz" }, "/artifacts/0/path", "release-evidence-pack.artifact"],
    [{ ...EXPECTED.artifacts[1]!, path: "a/../b.tgz" }, "/artifacts/0/path", "release-evidence-pack.artifact"],
    [{ ...EXPECTED.artifacts[1]!, path: "a\\b.tgz" }, "/artifacts/0/path", "release-evidence-pack.artifact"],
    [{ ...EXPECTED.artifacts[1]!, path: "C:/b.tgz" }, "/artifacts/0/path", "release-evidence-pack.artifact"],
    [{ ...EXPECTED.artifacts[1]!, path: "a//b.tgz" }, "/artifacts/0/path", "release-evidence-pack.artifact"],
    [{ ...EXPECTED.artifacts[1]!, sha256: "ABC" }, "/artifacts/0/sha256", "release-evidence-pack.artifact"],
    [{ ...EXPECTED.artifacts[1]!, bytes: -1 }, "/artifacts/0/bytes", "release-evidence-pack.artifact"],
    [{ ...EXPECTED.artifacts[1]!, extra: true }, "/artifacts/0/extra", "release-evidence-pack.unknown-key"],
  ] as const) {
    const pack = { ...structuredClone(EXPECTED), artifacts: [broken] };
    assert.deepEqual(findings(readReleaseEvidencePack(pack).problems), [[code, path]]);
  }

  const duplicateArtifact = { ...structuredClone(EXPECTED), artifacts: [EXPECTED.artifacts[1]!, EXPECTED.artifacts[1]!] };
  assert.deepEqual(findings(readReleaseEvidencePack(duplicateArtifact).problems), [["release-evidence-pack.artifact", "/artifacts/1/name"]]);

  for (const [required, path] of [
    ["nope", "/required"],
    [[""], "/required/0"],
    [["check:code", "check:code"], "/required/1"],
  ] as const) {
    const pack = { ...structuredClone(EXPECTED), required };
    assert.deepEqual(findings(readReleaseEvidencePack(pack).problems), [["release-evidence-pack.required", path]]);
  }

  const notObject = { ...structuredClone(EXPECTED), artifacts: [42] };
  assert.deepEqual(findings(readReleaseEvidencePack(notObject).problems), [["release-evidence-pack.artifact", "/artifacts/0"]]);
  const badCheckObject = { ...structuredClone(EXPECTED), checks: [42] };
  assert.deepEqual(findings(readReleaseEvidencePack(badCheckObject).problems), [["release-evidence-pack.check", "/checks/0"]]);
});

test("a pack with no tarball, no provenance subject, or a missing required check is refused", () => {
  const attestationsOnly = { ...structuredClone(EXPECTED), artifacts: [EXPECTED.artifacts[0]!] };
  assert.deepEqual(findings(readReleaseEvidencePack(attestationsOnly).problems), [
    ["release-evidence-pack.artifacts", "/artifacts"],
    ["release-evidence-pack.provenance-subject", "/provenance/subject/0"],
  ]);

  const subject = structuredClone(EXPECTED) as unknown as { provenance: { subject: unknown[] } };
  subject.provenance.subject.push({ name: "zz-extra.tgz", digest: { sha256: "0".repeat(64) } });
  assert.deepEqual(findings(readReleaseEvidencePack(subject).problems), [["release-evidence-pack.provenance-subject", "/provenance/subject/1"]]);

  const digest = structuredClone(EXPECTED) as ReleaseEvidencePack;
  (digest.artifacts.find((artifact) => artifact.kind === "tarball") as { sha256: string }).sha256 = "1".repeat(64);
  assert.deepEqual(findings(readReleaseEvidencePack(digest).problems), [
    ["release-evidence-pack.provenance-subject", `/artifacts/${EXPECTED.artifacts.indexOf(TARBALL)}`],
    ["release-evidence-pack.provenance-subject", "/provenance/subject/0"],
  ]);

  const required = { ...structuredClone(EXPECTED), required: ["check:code", "check:security"] };
  assert.deepEqual(findings(readReleaseEvidencePack(required).problems), [["release-evidence-pack.missing-check", "/required/1"]]);
});

test("a broken provenance statement is refused at the field the mapper names", () => {
  const cases: [unknown, string][] = [];
  const push = (mutate: (pack: Record<string, unknown>, provenance: Record<string, unknown>) => void): void => {
    const pack = structuredClone(EXPECTED) as unknown as Record<string, unknown>;
    const provenance = pack.provenance as Record<string, unknown>;
    mutate(pack, provenance);
    cases.push([pack, ""]);
  };
  {
    const pack = structuredClone(EXPECTED) as unknown as Record<string, unknown>;
    pack.provenance = "nope";
    cases.push([pack, "/provenance"]);
  }
  push((_pack, provenance) => { provenance._type = "other"; });
  cases[cases.length - 1]![1] = "/provenance/_type";
  push((_pack, provenance) => { provenance.predicateType = "other"; });
  cases[cases.length - 1]![1] = "/provenance/predicateType";
  push((_pack, provenance) => { provenance.subject = "nope"; });
  cases[cases.length - 1]![1] = "/provenance/subject";
  push((_pack, provenance) => { provenance.predicate = "nope"; });
  cases[cases.length - 1]![1] = "/provenance/predicate";
  push((_pack, provenance) => { provenance.subject = [{ name: "x", digest: { sha256: "ABC" } }]; });
  cases[cases.length - 1]![1] = "/provenance/subject/0";
  push((_pack, provenance) => { provenance.subject = [42]; });
  cases[cases.length - 1]![1] = "/provenance/subject/0";
  for (const [pack, path] of cases) {
    assert.deepEqual(findings(readReleaseEvidencePack(pack).problems), [["release-evidence-pack.provenance", path]]);
  }
});

test("assembly refuses a malformed input with a problem at each offending value", () => {
  assert.deepEqual(findings(createReleaseEvidencePack("nope").problems), [["release-evidence-pack.invalid", ""]]);

  const extra = { ...packInput(), extra: true };
  assert.deepEqual(findings(createReleaseEvidencePack(extra).problems), [["release-evidence-pack.unknown-key", "/extra"]]);

  const release = { ...packInput(), release: { version: " ", commit: "XYZ" } };
  assert.deepEqual(findings(createReleaseEvidencePack(release).problems), [
    ["release-evidence-pack.release", "/release/version"],
    ["release-evidence-pack.release", "/release/commit"],
  ]);

  const badRelease = { ...packInput(), release: "nope" };
  assert.deepEqual(findings(createReleaseEvidencePack(badRelease).problems), [["release-evidence-pack.invalid", "/release"]]);

  const notObject = { ...packInput(), release: [1] } as unknown as ReleaseEvidencePackInput;
  assert.deepEqual(findings(createReleaseEvidencePack(notObject).problems), [["release-evidence-pack.invalid", "/release"]]);

  for (const [checks, path] of [
    [42, ""],
    [[{ ...INPUT.checks[0]!, id: "" }], "/checks/0/id"],
    [[{ ...INPUT.checks[0]!, id: "check:code" }, { ...INPUT.checks[0]!, id: "check:code" }], "/checks/1/id"],
    [[{ ...INPUT.checks[0]!, kind: "lint" }], "/checks/0/kind"],
    [[{ ...INPUT.checks[0]!, status: "flaky" }], "/checks/0/status"],
    [[{ ...INPUT.checks[0]!, output: 42 }], "/checks/0/output"],
    [[{ ...INPUT.checks[0]!, extra: true }], "/checks/0/extra"],
    [[42], "/checks/0"],
  ] as const) {
    const input = { ...packInput(), checks } as unknown as ReleaseEvidencePackInput;
    const problems = createReleaseEvidencePack(input).problems;
    const code = path === "" ? "release-evidence-pack.invalid" : path.endsWith("/extra") ? "release-evidence-pack.unknown-key" : "release-evidence-pack.check";
    assert.deepEqual(findings(problems), [[code, path === "" ? "/checks" : path]]);
  }

  for (const [required, path] of [
    [undefined, "/required"],
    [[""], "/required/0"],
    [["check:code", "check:code"], "/required/1"],
  ] as const) {
    const input = { ...packInput(), required } as unknown as ReleaseEvidencePackInput;
    assert.deepEqual(findings(createReleaseEvidencePack(input).problems), [["release-evidence-pack.required", path]]);
  }

  const reference = { ...INPUT.artifacts[0]!, content: "x" };
  for (const [artifact, path] of [
    [{ ...reference, name: "" }, "/artifacts/0/name"],
    [{ ...reference, kind: "page" }, "/artifacts/0/kind"],
    [{ ...reference, path: "/tmp/a.tgz" }, "/artifacts/0/path"],
    [{ ...reference, path: "a/../b.tgz" }, "/artifacts/0/path"],
    [{ ...reference, path: "" }, "/artifacts/0/path"],
    [{ ...reference, content: 42 }, "/artifacts/0/content"],
    [{ ...reference, extra: true }, "/artifacts/0/extra"],
    [42, "/artifacts/0"],
  ] as const) {
    const input = { ...packInput(), artifacts: [artifact] } as unknown as ReleaseEvidencePackInput;
    const problems = createReleaseEvidencePack(input).problems;
    const code = path.endsWith("/extra") ? "release-evidence-pack.unknown-key" : "release-evidence-pack.artifact";
    assert.deepEqual(findings(problems), [[code, path]]);
  }

  const duplicate = { ...packInput(), artifacts: [packInput().artifacts[0]!, packInput().artifacts[0]!] };
  assert.deepEqual(findings(createReleaseEvidencePack(duplicate).problems), [["release-evidence-pack.artifact", "/artifacts/1/name"]]);

  const artifactList = { ...packInput(), artifacts: "nope" } as unknown as ReleaseEvidencePackInput;
  assert.deepEqual(findings(createReleaseEvidencePack(artifactList).problems), [["release-evidence-pack.invalid", "/artifacts"]]);
});

test("assembly refuses a pack with no tarball, a missing required check, or refused provenance", () => {
  const attestationsOnly = { ...packInput(), artifacts: packInput().artifacts.filter((artifact) => artifact.kind === "attestation") };
  assert.deepEqual(findings(createReleaseEvidencePack(attestationsOnly).problems), [["release-evidence-pack.artifacts", "/artifacts"]]);

  const required = { ...packInput(), required: ["check:code", "check:security"] };
  assert.deepEqual(findings(createReleaseEvidencePack(required).problems), [["release-evidence-pack.missing-check", "/required/1"]]);

  for (const [builder, path] of [
    ["/Users/me/build", "/provenance/builder/id"],
    ["", "/provenance/builder/id"],
  ] as const) {
    const provenance = { ...packInput().provenance, builder: { id: builder } };
    assert.deepEqual(findings(createReleaseEvidencePack({ ...packInput(), provenance }).problems), [
      ["release-evidence-pack.provenance", path],
    ]);
  }

  const unknown = { ...packInput(), provenance: { ...packInput().provenance, extra: true } };
  assert.deepEqual(findings(createReleaseEvidencePack(unknown).problems), [["release-evidence-pack.unknown-key", "/provenance/extra"]]);
});
