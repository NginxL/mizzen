/**
 * The Public Release Evidence Pack (#1658): one shareable document that binds a release to its
 * in-toto/SLSA provenance, its docs and code checks, and the tarball and attestation bytes it
 * carries.
 *
 * The pack is plain JSON plus the files it names. A consumer verifies it offline: it hashes the
 * bytes it actually downloaded, compares every artifact digest, confirms the provenance subject
 * set, and requires each check its own policy demands. Paths are relative with forward slashes,
 * checks carry output hashes instead of raw output, and there is no timestamp, host name, or local
 * absolute path, so a public pack names nothing private.
 *
 * `createReleaseEvidencePack`, `readReleaseEvidencePack`, and `verifyReleaseEvidencePack` live in
 * `../verification/release-evidence.ts`. The contract types are type-only, so no engine module
 * becomes public by landing beside them.
 */
import type { RepositorySnapshot } from "./source.ts";
import type { ProvenanceBuilder, ProvenanceStatement } from "./verification.ts";

/** The pack format only version 1 writes and reads. */
export type ReleaseEvidencePackVersion = 1;

/** What one carried file is: the built tarball, or one attestation document for it. */
export type ReleaseEvidenceArtifactKind = "attestation" | "tarball";

/** What one check covers: the code checks or the docs checks. */
export type ReleaseEvidenceCheckKind = "code" | "docs";

/** How one recorded check ended. `unrun` is explicit so a missing run is never read as a pass. */
export type ReleaseEvidenceCheckStatus = "passed" | "failed" | "skipped" | "unrun";

/** The release the pack describes. */
export interface ReleaseEvidenceRelease {
  /** The package version the tarball carries, as written in `package.json`. */
  readonly version: string;
  /** The exact commit the release was built from: 7 to 64 lowercase hexadecimal characters. */
  readonly commit: string;
}

/** One docs or code check, bound to the hash of what it printed. */
export interface ReleaseEvidenceCheck {
  /** Stable check id, unique in the pack. */
  readonly id: string;
  readonly kind: ReleaseEvidenceCheckKind;
  readonly status: ReleaseEvidenceCheckStatus;
  /** Lowercase SHA-256 of the check's output; the raw output is never carried. */
  readonly output: string;
}

/** One file the pack carries, named by a relative path and hashed by its bytes. */
export interface ReleaseEvidenceArtifact {
  /** The subject name a reader sees, such as the tarball or attestation file name. */
  readonly name: string;
  readonly kind: ReleaseEvidenceArtifactKind;
  /** Pack-relative path with forward slashes and no `..` segment. */
  readonly path: string;
  /** Lowercase SHA-256 of the file bytes. */
  readonly sha256: string;
  /** Byte length of the file. */
  readonly bytes: number;
}

/** The pack a producer writes and a consumer verifies offline. */
export interface ReleaseEvidencePack {
  readonly version: ReleaseEvidencePackVersion;
  readonly format: "mizzen-release-evidence-pack";
  readonly release: ReleaseEvidenceRelease;
  /** The in-toto Statement v1 whose subjects are the tarballs this pack carries. */
  readonly provenance: ProvenanceStatement;
  /** Every recorded check, sorted by id. */
  readonly checks: readonly ReleaseEvidenceCheck[];
  /** The check ids the pack itself requires, sorted by id. */
  readonly required: readonly string[];
  /** Every carried file, sorted by name. */
  readonly artifacts: readonly ReleaseEvidenceArtifact[];
}

/** The provenance part of the input: the source and builder, without artifact digests. */
export interface ReleaseEvidenceProvenanceInput {
  /** `PROVENANCE_INTEROP_VERSION`; this release reads only 1. */
  readonly version: 1;
  readonly source: RepositorySnapshot;
  readonly builder: ProvenanceBuilder;
}

/** One check a producer hands to the pack writer; a string output is hashed as UTF-8. */
export interface ReleaseEvidenceCheckInput {
  readonly id: string;
  readonly kind: ReleaseEvidenceCheckKind;
  readonly status: ReleaseEvidenceCheckStatus;
  readonly output: string | Uint8Array;
}

/** One file a producer hands to the pack writer; a string content is hashed as UTF-8. */
export interface ReleaseEvidenceArtifactInput {
  readonly name: string;
  readonly kind: ReleaseEvidenceArtifactKind;
  readonly path: string;
  readonly content: string | Uint8Array;
}

/** The unvalidated input a producer passes to `createReleaseEvidencePack`. */
export interface ReleaseEvidencePackInput {
  readonly release: ReleaseEvidenceRelease;
  readonly provenance: ReleaseEvidenceProvenanceInput;
  readonly checks: readonly ReleaseEvidenceCheckInput[];
  readonly required: readonly string[];
  readonly artifacts: readonly ReleaseEvidenceArtifactInput[];
}

/** One reason a pack or its input was refused. */
export interface ReleaseEvidencePackProblem {
  /** JSON Pointer to the offending value, such as `/artifacts/1/sha256`; `""` is the whole document. */
  readonly path: string;
  /** Stable identifier, such as `release-evidence-pack.artifact-mismatch`. */
  readonly code: string;
  /** What is wrong and what to do instead, in one sentence. */
  readonly message: string;
}

/** The result of assembling: the pack only when every input value passed. */
export interface ReleaseEvidencePackResult {
  readonly pack?: ReleaseEvidencePack;
  readonly problems: readonly ReleaseEvidencePackProblem[];
}

/** The result of reading: the pack only when its document is valid. */
export interface ReleaseEvidencePackReadResult {
  readonly pack?: ReleaseEvidencePack;
  readonly problems: readonly ReleaseEvidencePackProblem[];
}

/** One carried file as the verifier found it in the bytes it downloaded. */
export interface ReleaseEvidenceFileVerification {
  readonly name: string;
  readonly path: string;
  /** The digest the pack declares. */
  readonly sha256: string;
  /** The byte length the pack declares. */
  readonly bytes: number;
  /** True when the supplied bytes hash to the declared digest and length. */
  readonly matches: boolean;
}

/** What a consumer supplies to verify a pack: its own required checks and the files it downloaded. */
export interface ReleaseEvidenceVerificationInput {
  /** The check ids the consumer's policy requires; a pack that lost one fails. */
  readonly required: readonly string[];
  /** The actual bytes, keyed by the pack-relative path the pack names. */
  readonly files: Readonly<Record<string, Uint8Array>>;
}

/** What one verification decided, with the release and files it checked. */
export interface ReleaseEvidenceVerification {
  readonly version: ReleaseEvidencePackVersion;
  /** True exactly when `problems` is empty. */
  readonly ok: boolean;
  /** The release the pack names; absent when the pack itself could not be read. */
  readonly release?: ReleaseEvidenceRelease;
  /** Every carried file, sorted by name. */
  readonly artifacts: readonly ReleaseEvidenceFileVerification[];
  readonly problems: readonly ReleaseEvidencePackProblem[];
}
