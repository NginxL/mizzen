/**
 * The public release evidence pack contract, frozen against the fixture the implementation and the installed case
 * read. The pack names its release, maps the tarball to an in-toto/SLSA statement, records docs and code checks by
 * output hash, and carries every file by relative path and SHA-256. One fixture check is required by the consumer but
 * absent from the pack, and one tarball copy was changed after the pack was written.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  ReleaseEvidenceCheckInput,
  ReleaseEvidencePack,
  ReleaseEvidencePackInput,
} from "../src/contracts/release-evidence.ts";
import { RELEASE_EVIDENCE_PACK_VERSION } from "../src/contracts/version.ts";
import { canonicalJson, sha256 } from "../src/data/lock.ts";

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
const PACK = JSON.parse(readFileSync(join(FIXTURE, "expected.pack.json"), "utf8")) as ReleaseEvidencePack;
const REQUIRED_EXTRA = JSON.parse(readFileSync(join(FIXTURE, "required-extra.json"), "utf8")) as readonly string[];

/** Reads one checked-in fixture file as bytes. */
function bytes(path: string): Buffer {
  return readFileSync(join(FIXTURE, path));
}

test("the fixture names the release evidence pack version and canonical form", () => {
  assert.equal(RELEASE_EVIDENCE_PACK_VERSION, 1);
  assert.equal(PACK.version, RELEASE_EVIDENCE_PACK_VERSION);
  assert.equal(PACK.format, "mizzen-release-evidence-pack");
  assert.equal(PACK.release.version, INPUT.release.version);
  assert.equal(PACK.release.commit, INPUT.release.commit);
  const text = readFileSync(join(FIXTURE, "expected.pack.json"), "utf8");
  assert.equal(text, `${canonicalJson(PACK)}\n`, "the checked-in pack is canonical JSON with one trailing LF");
});

test("every carried file is a relative path whose bytes and length match the declared digest", () => {
  assert.deepEqual(
    PACK.artifacts.map((artifact) => artifact.name),
    [...PACK.artifacts.map((artifact) => artifact.name)].sort(),
  );
  for (const artifact of PACK.artifacts) {
    assert.doesNotMatch(artifact.path, /^(?:\/|[A-Za-z]:|.*\\)/u, artifact.name);
    assert.ok(
      artifact.path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== ".."),
      artifact.name,
    );
    const content = bytes(artifact.path);
    assert.equal(artifact.bytes, content.length, artifact.name);
    assert.equal(artifact.sha256, sha256(content), artifact.name);
  }
  assert.equal(INPUT.artifacts.length, PACK.artifacts.length);
  assert.deepEqual(
    PACK.artifacts.map((artifact) => artifact.kind).sort(),
    ["attestation", "tarball"],
  );
});

test("the provenance subjects are exactly the tarballs the pack carries", () => {
  const tarballs = PACK.artifacts.filter((artifact) => artifact.kind === "tarball");
  assert.ok(tarballs.length >= 1);
  assert.deepEqual(
    PACK.provenance.subject.map((subject) => subject.name),
    tarballs.map((artifact) => artifact.name),
  );
  for (const subject of PACK.provenance.subject) {
    const artifact = tarballs.find((entry) => entry.name === subject.name);
    assert.equal(subject.digest.sha256, artifact?.sha256, subject.name);
  }
  assert.equal(PACK.provenance._type, "https://in-toto.io/Statement/v1");
  assert.equal(PACK.provenance.predicateType, "https://slsa.dev/provenance/v1");
});

test("checks are sorted and record the SHA-256 of what each printed, never the output", () => {
  assert.deepEqual(
    PACK.checks.map((check) => check.id),
    [...PACK.checks.map((check) => check.id)].sort(),
  );
  for (const check of PACK.checks) {
    const declared = INPUT.checks.find((entry: ReleaseEvidenceCheckInput) => entry.id === check.id);
    assert.ok(declared, check.id);
    assert.equal(check.kind, declared.kind);
    assert.equal(check.status, declared.status);
    assert.equal(check.output, sha256(declared.output));
    assert.match(check.output, /^[0-9a-f]{64}$/u);
    assert.notEqual(check.output, declared.output);
  }
  assert.deepEqual(PACK.required, [...PACK.required].sort());
  for (const id of PACK.required) assert.ok(PACK.checks.some((check) => check.id === id), id);
});

test("the consumer policy requires one check the pack does not carry, and the tampered tarball no longer matches", () => {
  assert.ok(REQUIRED_EXTRA.length > PACK.required.length);
  assert.deepEqual(REQUIRED_EXTRA.slice(0, PACK.required.length), PACK.required);
  const removed = REQUIRED_EXTRA[REQUIRED_EXTRA.length - 1]!;
  assert.equal(PACK.checks.some((check) => check.id === removed), false);
  const tarball = PACK.artifacts.find((artifact) => artifact.kind === "tarball");
  assert.ok(tarball);
  assert.notEqual(sha256(bytes("tampered.tgz")), tarball.sha256);
});
