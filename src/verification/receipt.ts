/**
 * Bind a receipt to its commit, tarball, CI result, and inputs (#1191).
 *
 * A receipt is only useful if it names the exact package a release published. This check reads
 * the tarball the caller supplies, hashes it, and compares the SHA-256 with the package recorded
 * in the proof; it also compares the commit, requires a passing CI result, and rechecks every
 * transaction file against the public input. Replacing the tarball, the commit, or one input
 * file invalidates the receipt instead of silently verifying a different release.
 *
 * The proof's own hash is checked first, so editing the recorded package fields cannot make a
 * swapped tarball match.
 */
import { readFile } from "node:fs/promises";
import type {
  ReceiptVerification,
  VerificationFailure,
  VerificationProof,
  VerificationReceipt,
  VerificationReceiptArtifact,
  VerificationReceiptCheck,
  VerificationReceiptCheckStatus,
  VerificationReceiptCreateResult,
  VerificationReceiptInput,
  VerificationReceiptKind,
  VerificationReceiptProblem,
  VerificationReceiptProof,
  VerificationReceiptReadResult,
  VerificationReceiptSubject,
  VerificationReceiptVerification,
} from "../contracts/verification.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { proofHashMatches } from "./proof.ts";

/** What {@link verifyReceipt} compares against. */
export interface ReceiptInput {
  /** The commit the release was built from. */
  readonly commit: string;
  /** The tarball file the release published. */
  readonly tarball: string;
  /** The CI result for that commit. */
  readonly ci: "passed" | "failed" | "unknown";
  /** Site-relative path to the SHA-256 after the task, or `null` when absent. */
  readonly files: Readonly<Record<string, string | null>>;
}

/** Reads the receipt's package and checks every binding. */
export async function verifyReceipt(
  proof: VerificationProof,
  input: ReceiptInput,
): Promise<ReceiptVerification> {
  const failures: VerificationFailure[] = [];
  const fail = (code: string, message: string, path?: string): void => {
    failures.push({ code, message, ...(path === undefined ? {} : { path }) });
  };

  if (!proofHashMatches(proof)) {
    fail("verification.proof-hash", "The proof hash does not match the proof content; the record changed after it was written.");
  }
  if (proof.package === undefined) {
    fail("verification.package", "The proof is not bound to a release package.");
    return { ok: false, tarballSha256: "", failures };
  }

  let tarballSha256 = "";
  try {
    tarballSha256 = sha256(await readFile(input.tarball));
  } catch (err) {
    fail("verification.package", `The tarball "${input.tarball}" cannot be read: ${(err as Error).message}.`);
  }
  if (tarballSha256 !== "" && tarballSha256 !== proof.package.tarballSha256) {
    fail("verification.package", "The tarball SHA-256 does not match the proof's package.");
  }
  if (input.commit !== proof.package.commit || input.commit !== proof.transaction.commit) {
    fail("verification.package", "The commit does not match the proof's commit.");
  }
  if (input.ci !== "passed" || proof.package.ci !== "passed") {
    fail("verification.package", `The CI result is "${input.ci}" in the input and "${proof.package.ci}" in the proof; a release receipt needs "passed".`);
  }

  const recorded = new Map(proof.transaction.files.map((change) => [change.path, change.after]));
  const supplied = Object.keys(input.files).sort();
  const expected = [...recorded.keys()].sort();
  if (supplied.length !== expected.length || supplied.some((path, index) => path !== expected[index])) {
    fail("verification.input", "The input files do not name exactly the transaction's files.");
  }
  for (const [path, hash] of recorded) {
    if (!(path in input.files)) {
      fail("verification.input", `Input file "${path}" is missing.`, path);
    } else if (input.files[path] !== hash) {
      fail("verification.input", `Input file "${path}" changed after the receipt.`, path);
    }
  }

  return { ok: failures.length === 0, tarballSha256, failures };
}

/** The receipt format this build writes and reads. */
export const VERIFICATION_RECEIPT_VERSION = 1;

/** The kinds of proposal a receipt may attest. */
const RECEIPT_KINDS: readonly VerificationReceiptKind[] = ["build", "check", "edit", "publish", "test"];

/** The states a recorded check may end in. */
const CHECK_STATUSES: readonly VerificationReceiptCheckStatus[] = ["passed", "failed", "skipped", "unrun"];

/** A lowercase SHA-256. */
const RECEIPT_HASH = /^[a-f0-9]{64}$/;

/** True for a plain JSON object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True for a non-empty string after trimming. */
function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Compares strings by code point so every platform sorts alike. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A relative path with forward slashes that stays inside the repository. */
function isRelativePath(path: string): boolean {
  return path !== "" && !path.startsWith("/") && !path.startsWith("\\") && !/^[A-Za-z]:/u.test(path)
    && !path.includes("\\") && !path.split("/").includes("..");
}

/** The UTF-8 bytes of a string or a byte array. */
function receiptBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? new TextEncoder().encode(content) : content;
}

/** A problem at one JSON Pointer. */
function at(path: string, code: string, message: string): VerificationReceiptProblem {
  return { path, code, message };
}

/** Escapes one JSON Pointer segment. */
function pointer(value: string): string {
  return value.replace(/~/gu, "~0").replace(/\//gu, "~1");
}

/** Checks one object's keys against a fixed set, so a later version's fields are refused rather than guessed. */
function onlyKeys(value: Record<string, unknown>, keys: readonly string[], path: string, problems: VerificationReceiptProblem[]): void {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) {
      problems.push(at(`${path}/${pointer(key)}`, "verification-receipt.unknown-key", `Unknown field \`${key}\`; remove it or use a field version 1 names.`));
    }
  }
}

/** The text a producer writes and a consumer hashes: canonical JSON and one trailing LF. */
export function canonicalVerificationReceipt(receipt: VerificationReceipt): string {
  return `${canonicalJson(receipt)}\n`;
}

/** Reads one subject. */
function subjectOf(value: unknown, problems: VerificationReceiptProblem[]): VerificationReceiptSubject | undefined {
  if (!isObject(value)) {
    problems.push(at("/subject", "verification-receipt.type", "`subject` must be an object with `kind`, `id`, and `snapshot`."));
    return undefined;
  }
  onlyKeys(value, ["kind", "id", "snapshot"], "/subject", problems);
  let valid = true;
  if (!RECEIPT_KINDS.includes(value.kind as VerificationReceiptKind)) {
    problems.push(at("/subject/kind", "verification-receipt.invalid-kind", `\`subject.kind\` must be one of ${RECEIPT_KINDS.join(", ")}.`));
    valid = false;
  }
  if (!isText(value.id)) {
    problems.push(at("/subject/id", "verification-receipt.invalid-subject", "`subject.id` must be a non-empty id."));
    valid = false;
  }
  if (!isText(value.snapshot)) {
    problems.push(at("/subject/snapshot", "verification-receipt.invalid-subject", "`subject.snapshot` must be a non-empty snapshot id."));
    valid = false;
  }
  return valid
    ? { kind: value.kind as VerificationReceiptKind, id: (value.id as string).trim(), snapshot: (value.snapshot as string).trim() }
    : undefined;
}

/** Reads one proof entry from an already-digested receipt. */
function proofOf(value: unknown, path: string, problems: VerificationReceiptProblem[]): VerificationReceiptProof | undefined {
  if (!isObject(value)) {
    problems.push(at(path, "verification-receipt.type", "A proof must be an object with `id`, `kind`, `ref`, and `sha256`."));
    return undefined;
  }
  onlyKeys(value, ["id", "kind", "ref", "sha256"], path, problems);
  let valid = true;
  if (!isText(value.id)) {
    problems.push(at(`${path}/id`, "verification-receipt.invalid-proof", "A proof id must be non-empty."));
    valid = false;
  }
  if (!RECEIPT_KINDS.includes(value.kind as VerificationReceiptKind)) {
    problems.push(at(`${path}/kind`, "verification-receipt.invalid-kind", `A proof kind must be one of ${RECEIPT_KINDS.join(", ")}.`));
    valid = false;
  }
  if (typeof value.ref !== "string" || !isRelativePath(value.ref)) {
    problems.push(at(`${path}/ref`, "verification-receipt.invalid-path", "A proof ref must be relative, use forward slashes, and have no `..` segment."));
    valid = false;
  }
  if (typeof value.sha256 !== "string" || !RECEIPT_HASH.test(value.sha256)) {
    problems.push(at(`${path}/sha256`, "verification-receipt.invalid-digest", "A proof sha256 must be a lowercase SHA-256."));
    valid = false;
  }
  return valid
    ? {
        id: (value.id as string).trim(),
        kind: value.kind as VerificationReceiptKind,
        ref: value.ref as string,
        sha256: value.sha256 as string,
      }
    : undefined;
}

/** Reads one check entry from an already-digested receipt. */
function checkOf(value: unknown, path: string, problems: VerificationReceiptProblem[]): VerificationReceiptCheck | undefined {
  if (!isObject(value)) {
    problems.push(at(path, "verification-receipt.type", "A check must be an object with `id`, `status`, and `output`."));
    return undefined;
  }
  onlyKeys(value, ["id", "status", "output"], path, problems);
  let valid = true;
  if (!isText(value.id)) {
    problems.push(at(`${path}/id`, "verification-receipt.invalid-check", "A check id must be non-empty."));
    valid = false;
  }
  if (!CHECK_STATUSES.includes(value.status as VerificationReceiptCheckStatus)) {
    problems.push(at(`${path}/status`, "verification-receipt.invalid-check", `A check status must be one of ${CHECK_STATUSES.join(", ")}.`));
    valid = false;
  }
  if (typeof value.output !== "string" || !RECEIPT_HASH.test(value.output)) {
    problems.push(at(`${path}/output`, "verification-receipt.invalid-digest", "A check output must be a lowercase SHA-256."));
    valid = false;
  }
  return valid
    ? { id: (value.id as string).trim(), status: value.status as VerificationReceiptCheckStatus, output: value.output as string }
    : undefined;
}

/** Reads one artifact entry from an already-digested receipt. */
function artifactOf(value: unknown, path: string, problems: VerificationReceiptProblem[]): VerificationReceiptArtifact | undefined {
  if (!isObject(value)) {
    problems.push(at(path, "verification-receipt.type", "An artifact must be an object with `path`, `sha256`, and `bytes`."));
    return undefined;
  }
  onlyKeys(value, ["path", "sha256", "bytes"], path, problems);
  let valid = true;
  if (typeof value.path !== "string" || !isRelativePath(value.path)) {
    problems.push(at(`${path}/path`, "verification-receipt.invalid-path", "An artifact path must be relative, use forward slashes, and have no `..` segment."));
    valid = false;
  }
  if (typeof value.sha256 !== "string" || !RECEIPT_HASH.test(value.sha256)) {
    problems.push(at(`${path}/sha256`, "verification-receipt.invalid-digest", "An artifact sha256 must be a lowercase SHA-256."));
    valid = false;
  }
  if (!Number.isSafeInteger(value.bytes) || (value.bytes as number) < 0) {
    problems.push(at(`${path}/bytes`, "verification-receipt.invalid-artifact", "An artifact's `bytes` must be a non-negative integer."));
    valid = false;
  }
  return valid
    ? { path: value.path as string, sha256: value.sha256 as string, bytes: value.bytes as number }
    : undefined;
}

/**
 * Reads untrusted receipt JSON without touching artifact bytes: version, keys, shapes, sorting, duplicates, required
 * check coverage, and the receipt's own digest all have to pass, or no receipt is returned.
 */
export function readVerificationReceipt(value: unknown): VerificationReceiptReadResult {
  if (!isObject(value)) return { problems: [at("", "verification-receipt.type", "A receipt must be a JSON object.")] };
  const problems: VerificationReceiptProblem[] = [];
  onlyKeys(value, ["version", "id", "subject", "proofs", "checks", "artifacts", "required"], "", problems);
  if (value.version !== VERIFICATION_RECEIPT_VERSION) {
    problems.push(at("/version", "verification-receipt.version", "Only verification-receipt version 1 is supported; set `version` to 1."));
  }
  if (typeof value.id !== "string" || !RECEIPT_HASH.test(value.id)) {
    problems.push(at("/id", "verification-receipt.invalid-digest", "The receipt id must be a lowercase SHA-256."));
  }
  const subject = subjectOf(value.subject, problems);

  const proofs = listOf(value.proofs, "proofs", problems, proofOf);
  const checks = listOf(value.checks, "checks", problems, checkOf);
  const artifacts = listOf(value.artifacts, "artifacts", problems, artifactOf);
  const required = requiredOf(value.required, checks, problems);
  if (Array.isArray(value.required) && required !== undefined
    && value.required.some((entry, index) => entry !== required[index])) {
    problems.push(at("/required", "verification-receipt.unsorted", "`required` must be sorted by check id; sort it and create the receipt again."));
  }

  if (subject === undefined || proofs === undefined || checks === undefined || artifacts === undefined || required === undefined) {
    return { problems };
  }
  const body = {
    version: VERIFICATION_RECEIPT_VERSION as 1,
    subject,
    proofs,
    checks,
    artifacts,
    required,
  };
  const id = sha256(canonicalJson(body));
  if (value.id !== id) {
    problems.push(at("/id", "verification-receipt.digest", `The receipt id is ${String(value.id)}, but its body hashes to ${id}; create the receipt again.`));
  }
  return problems.length > 0 ? { problems } : { receipt: { ...body, id }, problems };
}

/** Reads one list, refusing a duplicate key and an order that is not sorted by it. */
function listOf<T extends { readonly id?: string; readonly path?: string }>(
  value: unknown,
  name: string,
  problems: VerificationReceiptProblem[],
  read: (entry: unknown, path: string, problems: VerificationReceiptProblem[]) => T | undefined,
): readonly T[] | undefined {
  if (!Array.isArray(value)) {
    problems.push(at(`/${name}`, "verification-receipt.type", `\`${name}\` must be a list.`));
    return undefined;
  }
  const entries: T[] = [];
  const seen = new Set<string>();
  let valid = true;
  value.forEach((entry, index) => {
    const path = `/${name}/${index}`;
    const parsed = read(entry, path, problems);
    if (parsed === undefined) {
      valid = false;
      return;
    }
    const key = parsed.id ?? parsed.path!;
    if (seen.has(key)) {
      problems.push(at(`${path}/${parsed.id === undefined ? "path" : "id"}`, "verification-receipt.duplicate-id", `\`${key}\` is listed twice; keep one entry.`));
      valid = false;
    } else {
      seen.add(key);
    }
    const previous = entries[entries.length - 1];
    const previousKey = previous === undefined ? undefined : previous.id ?? previous.path!;
    if (previousKey !== undefined && byCode(previousKey, key) >= 0) {
      problems.push(at(`${path}/${parsed.id === undefined ? "path" : "id"}`, "verification-receipt.unsorted", `\`${name}\` must be sorted by ${parsed.id === undefined ? "path" : "id"}; sort it and create the receipt again.`));
      valid = false;
    }
    entries.push(parsed);
  });
  if (entries.length === 0 && (name === "proofs" || name === "checks")) {
    problems.push(at(`/${name}`, "verification-receipt.empty", `\`${name}\` needs at least one entry; a receipt that records nothing cannot verify a proposal.`));
    valid = false;
  }
  return valid ? entries : undefined;
}

/** Reads the required check ids and refuses an empty, repeated, unsorted, or unknown id. */
function requiredOf(
  value: unknown,
  checks: readonly { readonly id: string }[] | undefined,
  problems: VerificationReceiptProblem[],
): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    problems.push(at("/required", "verification-receipt.type", "`required` must be a list of check ids."));
    return undefined;
  }
  const known = new Set((checks ?? []).map((entry) => entry.id));
  const ids: string[] = [];
  const seen = new Set<string>();
  let valid = true;
  value.forEach((entry, index) => {
    const path = `/required/${index}`;
    if (!isText(entry)) {
      problems.push(at(path, "verification-receipt.invalid-check", "A required check id must be a non-empty string."));
      valid = false;
    } else if (seen.has(entry)) {
      problems.push(at(path, "verification-receipt.duplicate-id", `The required check \`${entry}\` is listed twice; keep one copy.`));
      valid = false;
    } else if (!known.has(entry)) {
      problems.push(at(path, "verification-receipt.missing-check", `The required check \`${entry}\` is not recorded; add its result or stop requiring it.`));
      valid = false;
    } else {
      seen.add(entry);
      ids.push(entry);
    }
  });
  if (value.length === 0) {
    problems.push(at("/required", "verification-receipt.empty", "`required` needs at least one check id; a receipt with no required check proves nothing."));
    valid = false;
  }
  return valid ? ids.sort(byCode) : undefined;
}

/**
 * Builds a receipt from untrusted input. Every list is sorted and every digest derived, so the same input gives
 * byte-identical canonical bytes whatever order its arrays arrived in. Any problem returns no receipt.
 */
export function createVerificationReceipt(value: unknown): VerificationReceiptCreateResult {
  if (!isObject(value)) {
    return { problems: [at("", "verification-receipt.type", "A receipt input must be a JSON object.")] };
  }
  const input = value as unknown as VerificationReceiptInput;
  const problems: VerificationReceiptProblem[] = [];
  onlyKeys(value, ["subject", "proofs", "checks", "artifacts", "required"], "", problems);
  const subject = subjectOf(input.subject, problems);

  const proofs: VerificationReceiptProof[] = [];
  if (!Array.isArray(input.proofs)) {
    problems.push(at("/proofs", "verification-receipt.type", "`proofs` must be a list."));
  } else {
    const seen = new Set<string>();
    for (const [index, entry] of input.proofs.entries()) {
      const path = `/proofs/${index}`;
      if (!isObject(entry)) {
        problems.push(at(path, "verification-receipt.type", "A proof must be an object with `id`, `kind`, `ref`, and `content`."));
        continue;
      }
      onlyKeys(entry, ["id", "kind", "ref", "content"], path, problems);
      const id = isText(entry.id) ? entry.id.trim() : undefined;
      if (id === undefined) problems.push(at(`${path}/id`, "verification-receipt.invalid-proof", "A proof id must be non-empty."));
      else if (seen.has(id)) problems.push(at(`${path}/id`, "verification-receipt.duplicate-id", `The proof id \`${id}\` is used twice; keep one entry.`));
      else seen.add(id);
      if (!RECEIPT_KINDS.includes(entry.kind as VerificationReceiptKind)) {
        problems.push(at(`${path}/kind`, "verification-receipt.invalid-kind", `A proof kind must be one of ${RECEIPT_KINDS.join(", ")}.`));
      }
      if (typeof entry.ref !== "string" || !isRelativePath(entry.ref)) {
        problems.push(at(`${path}/ref`, "verification-receipt.invalid-path", "A proof ref must be relative, use forward slashes, and have no `..` segment."));
      }
      if (typeof entry.content !== "string" && !(entry.content instanceof Uint8Array)) {
        problems.push(at(`${path}/content`, "verification-receipt.invalid-proof", "A proof's `content` must be a string or a byte array."));
      }
      if (id !== undefined && RECEIPT_KINDS.includes(entry.kind as VerificationReceiptKind)
        && typeof entry.ref === "string" && isRelativePath(entry.ref)
        && (typeof entry.content === "string" || entry.content instanceof Uint8Array)) {
        proofs.push({
          id,
          kind: entry.kind as VerificationReceiptKind,
          ref: entry.ref,
          sha256: sha256(receiptBytes(entry.content)),
        });
      }
    }
  }

  const checks: VerificationReceiptCheck[] = [];
  if (!Array.isArray(input.checks)) {
    problems.push(at("/checks", "verification-receipt.type", "`checks` must be a list."));
  } else {
    const seen = new Set<string>();
    for (const [index, entry] of input.checks.entries()) {
      const path = `/checks/${index}`;
      if (!isObject(entry)) {
        problems.push(at(path, "verification-receipt.type", "A check must be an object with `id`, `status`, and `output`."));
        continue;
      }
      onlyKeys(entry, ["id", "status", "output"], path, problems);
      const id = isText(entry.id) ? entry.id.trim() : undefined;
      if (id === undefined) problems.push(at(`${path}/id`, "verification-receipt.invalid-check", "A check id must be non-empty."));
      else if (seen.has(id)) problems.push(at(`${path}/id`, "verification-receipt.duplicate-id", `The check id \`${id}\` is used twice; keep one entry.`));
      else seen.add(id);
      if (!CHECK_STATUSES.includes(entry.status as VerificationReceiptCheckStatus)) {
        problems.push(at(`${path}/status`, "verification-receipt.invalid-check", `A check status must be one of ${CHECK_STATUSES.join(", ")}.`));
      }
      if (typeof entry.output !== "string" && !(entry.output instanceof Uint8Array)) {
        problems.push(at(`${path}/output`, "verification-receipt.invalid-check", "A check's `output` must be a string or a byte array."));
      }
      if (id !== undefined && CHECK_STATUSES.includes(entry.status as VerificationReceiptCheckStatus)
        && (typeof entry.output === "string" || entry.output instanceof Uint8Array)) {
        checks.push({
          id,
          status: entry.status as VerificationReceiptCheckStatus,
          output: sha256(receiptBytes(entry.output)),
        });
      }
    }
  }

  const artifacts: VerificationReceiptArtifact[] = [];
  if (input.artifacts !== undefined && !Array.isArray(input.artifacts)) {
    problems.push(at("/artifacts", "verification-receipt.type", "`artifacts` must be a list."));
  } else {
    const seen = new Set<string>();
    for (const [index, entry] of (input.artifacts ?? []).entries()) {
      const path = `/artifacts/${index}`;
      if (!isObject(entry)) {
        problems.push(at(path, "verification-receipt.type", "An artifact must be an object with `path` and `content`."));
        continue;
      }
      onlyKeys(entry, ["path", "content"], path, problems);
      if (typeof entry.path !== "string" || !isRelativePath(entry.path)) {
        problems.push(at(`${path}/path`, "verification-receipt.invalid-path", "An artifact path must be relative, use forward slashes, and have no `..` segment."));
      } else if (seen.has(entry.path)) {
        problems.push(at(`${path}/path`, "verification-receipt.duplicate-id", `The artifact path \`${entry.path}\` is used twice; keep one entry.`));
      } else {
        seen.add(entry.path);
      }
      if (typeof entry.content !== "string" && !(entry.content instanceof Uint8Array)) {
        problems.push(at(`${path}/content`, "verification-receipt.invalid-artifact", "An artifact's `content` must be a string or a byte array."));
        continue;
      }
      if (typeof entry.path === "string" && isRelativePath(entry.path) && !artifacts.some((item) => item.path === entry.path)) {
        const bytes = receiptBytes(entry.content);
        artifacts.push({ path: entry.path, sha256: sha256(bytes), bytes: bytes.length });
      }
    }
  }

  const required = requiredOf(input.required, checks, problems);
  if (proofs.length === 0 && Array.isArray(input.proofs)) {
    problems.push(at("/proofs", "verification-receipt.empty", "`proofs` needs at least one entry; a receipt that maps no proof cannot verify a proposal."));
  }
  if (checks.length === 0 && Array.isArray(input.checks)) {
    problems.push(at("/checks", "verification-receipt.empty", "`checks` needs at least one entry; a receipt that records no check cannot verify a proposal."));
  }
  if (subject === undefined || required === undefined || problems.length > 0) {
    return { problems };
  }

  const body = {
    version: VERIFICATION_RECEIPT_VERSION as 1,
    subject,
    proofs: [...proofs].sort((a, b) => byCode(a.id, b.id)),
    checks: [...checks].sort((a, b) => byCode(a.id, b.id)),
    artifacts: [...artifacts].sort((a, b) => byCode(a.path, b.path)),
    required,
  };
  return { receipt: { ...body, id: sha256(canonicalJson(body)) }, problems };
}

/**
 * Verifies a receipt and its artifact bytes offline: the receipt must read, every artifact must be present with its
 * recorded byte length and SHA-256, and every required check must have passed. Missing, unrun, skipped, and failed
 * required checks fail the receipt, so an absent or unexecuted case can never pass the gate.
 */
export function verifyVerificationReceipt(
  value: unknown,
  artifacts: ReadonlyMap<string, string | Uint8Array> | Readonly<Record<string, string | Uint8Array>>,
): VerificationReceiptVerification {
  const read = readVerificationReceipt(value);
  if (read.receipt === undefined) return { ok: false, problems: read.problems };
  const receipt = read.receipt;
  const problems: VerificationReceiptProblem[] = [];
  const required = new Set(receipt.required);
  receipt.checks.forEach((check, index) => {
    if (!required.has(check.id)) return;
    if (check.status === "failed") {
      problems.push(at(`/checks/${index}/status`, "verification-receipt.check-failed", `The required check \`${check.id}\` failed; fix it and create the receipt again.`));
    } else if (check.status !== "passed") {
      problems.push(at(`/checks/${index}/status`, "verification-receipt.check-incomplete", `The required check \`${check.id}\` is ${check.status}; a receipt needs it passed.`));
    }
  });

  const supplied = artifacts instanceof Map ? artifacts : new Map(Object.entries(artifacts));
  receipt.artifacts.forEach((artifact, index) => {
    const content = supplied.get(artifact.path);
    if (content === undefined) {
      problems.push(at(`/artifacts/${index}`, "verification-receipt.missing-content", `\`${artifact.path}\` is named by the receipt but missing from the artifacts.`));
      return;
    }
    const bytes = receiptBytes(content);
    if (bytes.length !== artifact.bytes) {
      problems.push(at(`/artifacts/${index}/bytes`, "verification-receipt.content-mismatch", `\`${artifact.path}\` has ${bytes.length} bytes, not ${artifact.bytes}; restore the original bytes.`));
      return;
    }
    const hash = sha256(bytes);
    if (hash !== artifact.sha256) {
      problems.push(at(`/artifacts/${index}/sha256`, "verification-receipt.content-mismatch", `\`${artifact.path}\` hashes to ${hash}, not ${artifact.sha256}; restore the original bytes.`));
    }
  });

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, receipt, problems };
}
