/**
 * Assemble and verify the public release evidence pack (#1661).
 *
 * A producer hands over the release version and commit, the provenance source and builder, the docs and code checks,
 * and the files the pack should carry. Assembly hashes each check output and each file, maps the tarballs to an
 * in-toto/SLSA statement with the existing provenance mapper, and sorts every list so the same input gives the same
 * bytes. A consumer then reads the pack offline, hashes the bytes it actually downloaded, compares every digest and
 * the provenance subject set, and requires each check its own policy names. Nothing is evaluated, and no clock,
 * network, signing key, or local absolute path is involved.
 */
import type {
  ReleaseEvidenceArtifact,
  ReleaseEvidenceArtifactInput,
  ReleaseEvidenceCheck,
  ReleaseEvidenceCheckInput,
  ReleaseEvidenceFileVerification,
  ReleaseEvidencePack,
  ReleaseEvidencePackProblem,
  ReleaseEvidencePackReadResult,
  ReleaseEvidencePackResult,
  ReleaseEvidenceRelease,
  ReleaseEvidenceVerification,
} from "../contracts/release-evidence.ts";
import type { ProvenanceStatement } from "../contracts/verification.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { buildProvenanceStatement } from "./proof.ts";

const VERSION = 1 as const;
const FORMAT = "mizzen-release-evidence-pack" as const;
const HASH = /^[0-9a-f]{64}$/u;
const COMMIT = /^[0-9a-f]{7,64}$/u;
const PACK_KEYS = ["artifacts", "checks", "format", "provenance", "release", "required", "version"] as const;
const INPUT_KEYS = ["artifacts", "checks", "provenance", "release", "required"] as const;
const CHECK_KEYS = ["id", "kind", "output", "status"] as const;
const ARTIFACT_KEYS = ["bytes", "kind", "name", "path", "sha256"] as const;
const ARTIFACT_INPUT_KEYS = ["content", "kind", "name", "path"] as const;
const RELEASE_KEYS = ["commit", "version"] as const;
const CHECK_KINDS = ["code", "docs"] as const;
const CHECK_STATUSES = ["failed", "passed", "skipped", "unrun"] as const;
const ARTIFACT_KINDS = ["attestation", "tarball"] as const;

/**
 * Assembles one pack from release outputs. The provenance statement is built from the same tarball digests the pack
 * carries, so the two cannot disagree. A refused input returns every problem and no pack.
 */
export function createReleaseEvidencePack(value: unknown): ReleaseEvidencePackResult {
  if (!isRecord(value)) {
    return { problems: [problem("", "release-evidence-pack.invalid", "The pack input must be a JSON object; write `release`, `provenance`, `checks`, `required`, and `artifacts`.")] };
  }
  const problems: ReleaseEvidencePackProblem[] = [];
  unknownKeys(value, INPUT_KEYS, "", problems);
  const release = releaseOf(value.release, problems);
  const checks = checksOf(value.checks, problems, false);
  const required = requiredOf(value.required, problems);
  const artifacts = artifactsOf(value.artifacts, problems, false);

  let provenance: ProvenanceStatement | undefined;
  if (artifacts !== undefined) {
    const tarballs = artifacts.filter((artifact) => artifact.kind === "tarball");
    if (tarballs.length === 0) {
      problems.push(problem("/artifacts", "release-evidence-pack.artifacts", "A pack needs at least one `tarball`; provenance with no subject proves nothing."));
    } else {
      provenance = provenanceOf(value.provenance, tarballs, problems);
    }
  }
  if (release === undefined || checks === undefined || required === undefined || artifacts === undefined || provenance === undefined) {
    return { problems };
  }

  const pack: ReleaseEvidencePack = {
    version: VERSION,
    format: FORMAT,
    release,
    provenance,
    checks,
    required,
    artifacts,
  };
  crossCheck(pack, problems);
  return problems.length === 0 ? { pack, problems } : { problems };
}

/** The document a producer writes: canonical JSON with one trailing LF. */
export function canonicalReleaseEvidencePack(pack: ReleaseEvidencePack): string {
  return `${canonicalJson(pack)}\n`;
}

/**
 * Reads an untrusted pack document without reading any file. The shape and the cross-field rules must hold: every
 * required check is recorded, and the provenance subjects are exactly the tarballs the pack carries.
 */
export function readReleaseEvidencePack(value: unknown): ReleaseEvidencePackReadResult {
  if (!isRecord(value)) {
    return { problems: [problem("", "release-evidence-pack.invalid", "A pack must be a JSON object with `version`, `format`, `release`, `provenance`, `checks`, `required`, and `artifacts`.")] };
  }
  const problems: ReleaseEvidencePackProblem[] = [];
  unknownKeys(value, PACK_KEYS, "", problems);
  if (value.version !== VERSION) {
    problems.push(problem("/version", "release-evidence-pack.version", "Only release evidence pack version 1 is supported; set `version` to 1."));
  }
  if (value.format !== FORMAT) {
    problems.push(problem("/format", "release-evidence-pack.format", `\`format\` must be "${FORMAT}".`));
  }
  const release = releaseOf(value.release, problems);
  const provenance = statementOf(value.provenance, problems);
  const checks = checksOf(value.checks, problems, true);
  const required = requiredOf(value.required, problems);
  const artifacts = artifactsOf(value.artifacts, problems, true);
  if (artifacts !== undefined && !artifacts.some((artifact) => artifact.kind === "tarball")) {
    problems.push(problem("/artifacts", "release-evidence-pack.artifacts", "A pack needs at least one `tarball`; a pack with no artifact proves nothing."));
  }
  if (release === undefined || provenance === undefined || checks === undefined || required === undefined || artifacts === undefined) {
    return { problems };
  }
  const pack: ReleaseEvidencePack = { version: VERSION, format: FORMAT, release, provenance, checks, required, artifacts };
  crossCheck(pack, problems);
  return problems.length === 0 ? { pack, problems } : { problems };
}

/**
 * Verifies one pack offline. The consumer supplies the bytes it downloaded and the checks its policy requires; every
 * declared digest, the provenance subject set, and every required check must agree, or `ok` is false.
 */
export function verifyReleaseEvidencePack(value: unknown, input: unknown): ReleaseEvidenceVerification {
  const read = readReleaseEvidencePack(value);
  const problems = [...read.problems];
  const pack = read.pack;
  if (pack === undefined) return { version: VERSION, ok: false, artifacts: [], problems };
  if (!isRecord(input)) {
    problems.push(problem("/input", "release-evidence-pack.invalid", "Verification input must be an object with `required` and `files`."));
    return { version: VERSION, ok: false, release: pack.release, artifacts: [], problems };
  }

  const files = input.files;
  if (!isRecord(files)) {
    problems.push(problem("/input/files", "release-evidence-pack.invalid", "`files` must map each pack path to the bytes you downloaded."));
  }
  const artifacts: ReleaseEvidenceFileVerification[] = [];
  pack.artifacts.forEach((artifact, index) => {
    const supplied = isRecord(files) ? files[artifact.path] : undefined;
    if (!(supplied instanceof Uint8Array)) {
      problems.push(problem(`/artifacts/${index}`, "release-evidence-pack.artifact-missing", `No bytes were supplied for \`${artifact.path}\`; download the file the pack names.`));
      artifacts.push({ name: artifact.name, path: artifact.path, sha256: artifact.sha256, bytes: artifact.bytes, matches: false });
      return;
    }
    const matches = supplied.length === artifact.bytes && sha256(supplied) === artifact.sha256;
    if (!matches) {
      problems.push(problem(`/artifacts/${index}/sha256`, "release-evidence-pack.artifact-mismatch", `The bytes at \`${artifact.path}\` do not match the pack's SHA-256 and length; use the exact file the release published.`));
    }
    artifacts.push({ name: artifact.name, path: artifact.path, sha256: artifact.sha256, bytes: artifact.bytes, matches });
  });

  const required = requiredOf(input.required, problems);
  for (const [index, id] of (required ?? []).entries()) {
    const checkIndex = pack.checks.findIndex((check) => check.id === id);
    const check = pack.checks[checkIndex];
    if (check === undefined) {
      problems.push(problem(`/required/${index}`, "release-evidence-pack.missing-check", `The pack does not record the required check \`${id}\`; add its result or stop requiring it.`));
    } else if (check.status === "failed") {
      problems.push(problem(`/checks/${checkIndex}/status`, "release-evidence-pack.check-failed", `The required check \`${id}\` failed; fix it and create the pack again.`));
    } else if (check.status !== "passed") {
      problems.push(problem(`/checks/${checkIndex}/status`, "release-evidence-pack.check-incomplete", `The required check \`${id}\` is ${check.status}; a pack needs it passed.`));
    }
  }

  return { version: VERSION, ok: problems.length === 0, release: pack.release, artifacts, problems };
}

/** Reads the provenance input and maps it with the tarballs the pack actually carries. */
function provenanceOf(value: unknown, tarballs: readonly ReleaseEvidenceArtifact[], problems: ReleaseEvidencePackProblem[]): ProvenanceStatement | undefined {
  if (isRecord(value)) unknownKeys(value, ["builder", "source", "version"], "/provenance", problems);
  const mapped = buildProvenanceStatement({
    version: isRecord(value) ? value.version : undefined,
    source: isRecord(value) ? value.source : undefined,
    builder: isRecord(value) ? value.builder : undefined,
    artifacts: tarballs.map((artifact) => ({ name: artifact.name, sha256: artifact.sha256 })),
  });
  if (mapped.problems.length > 0) {
    for (const entry of mapped.problems) {
      problems.push(problem(`/provenance${entry.path}`, "release-evidence-pack.provenance", entry.message));
    }
    return undefined;
  }
  return mapped.statement;
}

/** Reads the fixed in-toto/SLSA statement fields and its subjects, which the pack checks against its tarballs. */
function statementOf(value: unknown, problems: ReleaseEvidencePackProblem[]): ProvenanceStatement | undefined {
  if (!isRecord(value)) {
    problems.push(problem("/provenance", "release-evidence-pack.provenance", "`provenance` must be an in-toto Statement v1 object with a SLSA provenance v1 predicate."));
    return undefined;
  }
  let valid = true;
  if (value._type !== "https://in-toto.io/Statement/v1") {
    problems.push(problem("/provenance/_type", "release-evidence-pack.provenance", "`provenance._type` must be \"https://in-toto.io/Statement/v1\"."));
    valid = false;
  }
  if (value.predicateType !== "https://slsa.dev/provenance/v1") {
    problems.push(problem("/provenance/predicateType", "release-evidence-pack.provenance", "`provenance.predicateType` must be \"https://slsa.dev/provenance/v1\"."));
    valid = false;
  }
  if (!Array.isArray(value.subject)) {
    problems.push(problem("/provenance/subject", "release-evidence-pack.provenance", "`provenance.subject` must list the tarball subjects."));
    return undefined;
  }
  if (!isRecord(value.predicate)) {
    problems.push(problem("/provenance/predicate", "release-evidence-pack.provenance", "`provenance.predicate` must be the SLSA provenance v1 object the mapper writes."));
    valid = false;
  }
  const subject: { readonly name: string; readonly digest: { readonly sha256: string } }[] = [];
  value.subject.forEach((entry: unknown, index: number) => {
    const path = `/provenance/subject/${index}`;
    if (!isRecord(entry) || typeof entry.name !== "string" || entry.name.trim() === "" || !isRecord(entry.digest) || typeof entry.digest.sha256 !== "string" || !HASH.test(entry.digest.sha256)) {
      problems.push(problem(path, "release-evidence-pack.provenance", "A subject needs a non-empty name and a lowercase SHA-256 digest."));
      valid = false;
      return;
    }
    subject.push({ name: entry.name, digest: { sha256: entry.digest.sha256 } });
  });
  if (!valid) return undefined;
  return {
    _type: "https://in-toto.io/Statement/v1",
    predicateType: "https://slsa.dev/provenance/v1",
    subject: subject.sort((a, b) => byCode(a.name, b.name)),
    predicate: value.predicate as ProvenanceStatement["predicate"],
  };
}

/** Validates the release object. */
function releaseOf(value: unknown, problems: ReleaseEvidencePackProblem[]): ReleaseEvidenceRelease | undefined {
  if (!isRecord(value)) {
    problems.push(problem("/release", "release-evidence-pack.invalid", "`release` must be an object with `version` and `commit`."));
    return undefined;
  }
  let valid = unknownKeys(value, RELEASE_KEYS, "/release", problems);
  if (typeof value.version !== "string" || value.version.trim() === "") {
    problems.push(problem("/release/version", "release-evidence-pack.release", "`release.version` must be the non-empty package version."));
    valid = false;
  }
  if (typeof value.commit !== "string" || !COMMIT.test(value.commit)) {
    problems.push(problem("/release/commit", "release-evidence-pack.release", "`release.commit` must be 7 to 64 lowercase hexadecimal characters."));
    valid = false;
  }
  if (!valid) return undefined;
  return { version: value.version as string, commit: value.commit as string };
}

/** Validates checks, hashing an input's output and requiring a pack's output to already be a SHA-256. */
function checksOf(value: unknown, problems: ReleaseEvidencePackProblem[], hashed: boolean): ReleaseEvidenceCheck[] | undefined {
  if (!Array.isArray(value)) {
    problems.push(problem("/checks", "release-evidence-pack.invalid", "`checks` must list every recorded docs and code check."));
    return undefined;
  }
  const ids = new Set<string>();
  let valid = true;
  const checks: ReleaseEvidenceCheck[] = [];
  value.forEach((entry: unknown, index: number) => {
    const path = `/checks/${index}`;
    if (!isRecord(entry)) {
      problems.push(problem(path, "release-evidence-pack.check", "A check must be an object with `id`, `kind`, `status`, and `output`."));
      valid = false;
      return;
    }
    let ok = unknownKeys(entry, CHECK_KEYS, path, problems);
    if (typeof entry.id !== "string" || entry.id.trim() === "") {
      problems.push(problem(`${path}/id`, "release-evidence-pack.check", "A check needs a non-empty id."));
      ok = false;
    } else if (ids.has(entry.id)) {
      problems.push(problem(`${path}/id`, "release-evidence-pack.check", `The check \`${entry.id}\` is listed twice; keep one result.`));
      ok = false;
    } else {
      ids.add(entry.id);
    }
    if (!(CHECK_KINDS as readonly unknown[]).includes(entry.kind)) {
      problems.push(problem(`${path}/kind`, "release-evidence-pack.check", `A check kind must be one of ${CHECK_KINDS.join(", ")}.`));
      ok = false;
    }
    if (!(CHECK_STATUSES as readonly unknown[]).includes(entry.status)) {
      problems.push(problem(`${path}/status`, "release-evidence-pack.check", `A check status must be one of ${CHECK_STATUSES.join(", ")}.`));
      ok = false;
    }
    let output: string | undefined;
    if (hashed) {
      if (typeof entry.output !== "string" || !HASH.test(entry.output)) {
        problems.push(problem(`${path}/output`, "release-evidence-pack.check", "`output` must be the lowercase SHA-256 of what the check printed; the raw output is never carried."));
        ok = false;
      } else {
        output = entry.output;
      }
    } else if (!isBytes(entry.output)) {
      problems.push(problem(`${path}/output`, "release-evidence-pack.check", "`output` must be the check's output as a string or bytes so it can be hashed."));
      ok = false;
    } else {
      output = sha256(entry.output);
    }
    if (!ok) {
      valid = false;
      return;
    }
    checks.push({ id: entry.id as string, kind: entry.kind as ReleaseEvidenceCheck["kind"], status: entry.status as ReleaseEvidenceCheck["status"], output: output as string });
  });
  return valid ? checks.sort((a, b) => byCode(a.id, b.id)) : undefined;
}

/** Validates the required ids, refusing an empty, repeated, or non-string id, and sorts them. */
function requiredOf(value: unknown, problems: ReleaseEvidencePackProblem[]): string[] | undefined {
  if (!Array.isArray(value)) {
    problems.push(problem("/required", "release-evidence-pack.required", "`required` must list the check ids this pack or policy requires."));
    return undefined;
  }
  const ids = new Set<string>();
  let valid = true;
  value.forEach((entry: unknown, index: number) => {
    if (typeof entry !== "string" || entry.trim() === "") {
      problems.push(problem(`/required/${index}`, "release-evidence-pack.required", "A required check id must be a non-empty string."));
      valid = false;
    } else if (ids.has(entry)) {
      problems.push(problem(`/required/${index}`, "release-evidence-pack.required", `The required check \`${entry}\` is listed twice; keep one copy.`));
      valid = false;
    } else {
      ids.add(entry);
    }
  });
  return valid ? [...ids].sort(byCode) : undefined;
}

/** Validates carried files, hashing an input's content and requiring a pack's digest and length to already be fixed. */
function artifactsOf(value: unknown, problems: ReleaseEvidencePackProblem[], hashed: boolean): ReleaseEvidenceArtifact[] | undefined {
  if (!Array.isArray(value)) {
    problems.push(problem("/artifacts", "release-evidence-pack.invalid", "`artifacts` must list every file the pack carries."));
    return undefined;
  }
  const names = new Set<string>();
  let valid = true;
  const artifacts: ReleaseEvidenceArtifact[] = [];
  value.forEach((entry: unknown, index: number) => {
    const path = `/artifacts/${index}`;
    if (!isRecord(entry)) {
      problems.push(problem(path, "release-evidence-pack.artifact", "An artifact must be an object with a name, kind, path, and its content or digest."));
      valid = false;
      return;
    }
    let ok = unknownKeys(entry, hashed ? ARTIFACT_KEYS : ARTIFACT_INPUT_KEYS, path, problems);
    if (typeof entry.name !== "string" || entry.name.trim() === "") {
      problems.push(problem(`${path}/name`, "release-evidence-pack.artifact", "An artifact needs a non-empty name."));
      ok = false;
    } else if (names.has(entry.name)) {
      problems.push(problem(`${path}/name`, "release-evidence-pack.artifact", `The artifact \`${entry.name}\` is listed twice; keep one copy.`));
      ok = false;
    } else {
      names.add(entry.name);
    }
    if (!(ARTIFACT_KINDS as readonly unknown[]).includes(entry.kind)) {
      problems.push(problem(`${path}/kind`, "release-evidence-pack.artifact", `An artifact kind must be one of ${ARTIFACT_KINDS.join(", ")}.`));
      ok = false;
    }
    if (typeof entry.path !== "string" || !relativePath(entry.path)) {
      problems.push(problem(`${path}/path`, "release-evidence-pack.artifact", "An artifact path must be relative, `/`-separated, and stay inside the pack."));
      ok = false;
    }
    let digest: string | undefined;
    let bytes: number | undefined;
    if (hashed) {
      if (typeof entry.sha256 !== "string" || !HASH.test(entry.sha256)) {
        problems.push(problem(`${path}/sha256`, "release-evidence-pack.artifact", "`sha256` must be the lowercase SHA-256 of the file bytes."));
        ok = false;
      }
      if (typeof entry.bytes !== "number" || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
        problems.push(problem(`${path}/bytes`, "release-evidence-pack.artifact", "`bytes` must be the file's non-negative byte length."));
        ok = false;
      }
      digest = entry.sha256 as string;
      bytes = entry.bytes as number;
    } else if (!isBytes(entry.content)) {
      problems.push(problem(`${path}/content`, "release-evidence-pack.artifact", "`content` must be the file bytes or text so it can be hashed."));
      ok = false;
    } else {
      digest = sha256(entry.content);
      bytes = typeof entry.content === "string" ? Buffer.byteLength(entry.content, "utf8") : entry.content.length;
    }
    if (!ok) {
      valid = false;
      return;
    }
    artifacts.push({
      name: entry.name as string,
      kind: entry.kind as ReleaseEvidenceArtifact["kind"],
      path: entry.path as string,
      sha256: digest as string,
      bytes: bytes as number,
    });
  });
  return valid ? artifacts.sort((a, b) => byCode(a.name, b.name)) : undefined;
}

/** Refuses a required check with no result and a provenance subject set that differs from the carried tarballs. */
function crossCheck(pack: ReleaseEvidencePack, problems: ReleaseEvidencePackProblem[]): void {
  pack.artifacts.forEach((artifact, index) => {
    if (artifact.kind !== "tarball") return;
    const subject = pack.provenance.subject.find((entry) => entry.name === artifact.name);
    if (subject === undefined || subject.digest.sha256 !== artifact.sha256) {
      problems.push(problem(`/artifacts/${index}`, "release-evidence-pack.provenance-subject", `The tarball \`${artifact.name}\` is not a provenance subject with this digest; map it with the file the pack carries.`));
    }
  });
  pack.provenance.subject.forEach((subject, index) => {
    const artifact = pack.artifacts.find((entry) => entry.kind === "tarball" && entry.name === subject.name);
    if (artifact === undefined || artifact.sha256 !== subject.digest.sha256) {
      problems.push(problem(`/provenance/subject/${index}`, "release-evidence-pack.provenance-subject", `The pack does not carry the provenance subject \`${subject.name}\` with this digest.`));
    }
  });
  pack.required.forEach((id, index) => {
    if (!pack.checks.some((check) => check.id === id)) {
      problems.push(problem(`/required/${index}`, "release-evidence-pack.missing-check", `The pack requires \`${id}\` but records no result for it.`));
    }
  });
}

/** True for a relative, `/`-separated path that cannot leave the pack. */
function relativePath(value: string): boolean {
  if (value === "" || value.startsWith("/") || value.includes("\\") || /^[A-Za-z]:/u.test(value)) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** True for text or bytes that can be hashed. */
function isBytes(value: unknown): value is string | Uint8Array {
  return typeof value === "string" || value instanceof Uint8Array;
}

/** Refuses every field the contract does not name, in code point order. */
function unknownKeys(value: Record<string, unknown>, allowed: readonly string[], base: string, problems: ReleaseEvidencePackProblem[]): boolean {
  let known = true;
  for (const key of Object.keys(value).sort(byCode)) {
    if (!allowed.includes(key)) {
      known = false;
      problems.push(problem(`${base}/${key}`, "release-evidence-pack.unknown-key", `Unknown field \`${key}\`; remove it or use a field the pack contract names.`));
    }
  }
  return known;
}

/** Builds one problem. */
function problem(path: string, code: string, message: string): ReleaseEvidencePackProblem {
  return { path, code, message };
}

/** True for a plain JSON object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Sorts by code point so every platform reports the same order. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
