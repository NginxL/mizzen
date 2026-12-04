// acc-030-release-evidence-pack: the compiled package verifies the checked-in candidate pack offline from the bytes
// on disk, detects a tarball changed after the pack was written and a required check the pack lost, and assembles the
// same canonical bytes whatever order the release outputs are listed in. The package is compiled into a temporary
// folder, so this exercises what a consumer installs, not the test sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Contracts from "../../src/contracts/index.ts";
import type { ReleaseEvidencePack, ReleaseEvidencePackInput } from "../../src/contracts/release-evidence.ts";
import type * as ReleaseEvidence from "../../src/verification/release-evidence.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/release-evidence-pack/", import.meta.url));

interface ArtifactReference {
  readonly name: string;
  readonly kind: "attestation" | "tarball";
  readonly path: string;
}

interface InputFixture extends Omit<ReleaseEvidencePackInput, "artifacts"> {
  readonly artifacts: readonly ArtifactReference[];
}

let compiled: string;
let module: typeof ReleaseEvidence;
let contracts: typeof Contracts;

/** Reads one checked-in fixture as decoded JSON. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as T;
}

/** Reads one checked-in fixture file as bytes. */
function bytes(path: string): Buffer {
  return readFileSync(join(FIXTURE, path));
}

/** The fixture input with each artifact reference replaced by its checked-in content. */
function packInput(): ReleaseEvidencePackInput {
  return {
    ...fixture<InputFixture>("input.json"),
    artifacts: fixture<InputFixture>("input.json").artifacts.map((artifact) => ({ ...artifact, content: bytes(artifact.path) })),
  };
}

/** The consumer input that verifies the fixture pack from the checked-in bytes. */
function verificationInput(): { required: readonly string[]; files: Record<string, Uint8Array> } {
  const pack = fixture<ReleaseEvidencePack>("expected.pack.json");
  return {
    required: [...pack.required],
    files: Object.fromEntries(pack.artifacts.map((artifact) => [artifact.path, bytes(artifact.path)])),
  };
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "release-evidence-pack-package-"));
  execFileSync(
    process.execPath,
    [
      join(PACKAGE, "node_modules", "typescript", "bin", "tsc"),
      "-p",
      join(PACKAGE, "tsconfig.build.json"),
      "--outDir",
      join(compiled, "dist"),
    ],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
  module = (await import(pathToFileURL(join(compiled, "dist", "verification", "release-evidence.js")).href)) as typeof ReleaseEvidence;
  contracts = (await import(pathToFileURL(join(compiled, "dist", "contracts", "index.js")).href)) as typeof Contracts;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1666 the installed package verifies the candidate pack offline from the checked-in bytes", () => {
  assert.equal(contracts.RELEASE_EVIDENCE_PACK_VERSION, 1);
  const pack = fixture<ReleaseEvidencePack>("expected.pack.json");
  const result = module.verifyReleaseEvidencePack(pack, verificationInput());
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  assert.deepEqual(result.release, pack.release);
  assert.deepEqual(
    result.artifacts.map((artifact) => [artifact.path, artifact.matches]),
    pack.artifacts.map((artifact) => [artifact.path, true]),
  );
});

test("#1666 the installed package detects a tarball changed after the pack was written", () => {
  const pack = fixture<ReleaseEvidencePack>("expected.pack.json");
  const tarball = pack.artifacts.find((artifact) => artifact.kind === "tarball");
  assert.ok(tarball);
  const input = verificationInput();
  const result = module.verifyReleaseEvidencePack(pack, {
    ...input,
    files: { ...input.files, [tarball.path]: bytes("tampered.tgz") },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => [problem.code, problem.path]),
    [["release-evidence-pack.artifact-mismatch", `/artifacts/${pack.artifacts.indexOf(tarball)}/sha256`]],
  );
  assert.equal(result.artifacts.find((artifact) => artifact.path === tarball.path)?.matches, false);
});

test("#1666 the installed package detects a required check the pack lost", () => {
  const pack = fixture<ReleaseEvidencePack>("expected.pack.json");
  const result = module.verifyReleaseEvidencePack(pack, {
    ...verificationInput(),
    required: fixture<readonly string[]>("required-extra.json"),
  });
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map((problem) => [problem.code, problem.path]),
    [["release-evidence-pack.missing-check", "/required/2"]],
  );
});

test("#1666 the installed package assembles the same canonical bytes in any input order", () => {
  const input = packInput();
  const expected = readFileSync(join(FIXTURE, "expected.pack.json"), "utf8");
  const created = module.createReleaseEvidencePack(input);
  assert.deepEqual(created.problems, []);
  assert.equal(module.canonicalReleaseEvidencePack(created.pack!), expected);
  const reversed = {
    ...structuredClone(input),
    checks: [...input.checks].reverse(),
    required: [...input.required].reverse(),
    artifacts: [...input.artifacts].reverse(),
  };
  assert.equal(module.canonicalReleaseEvidencePack(module.createReleaseEvidencePack(reversed).pack!), expected);
});
