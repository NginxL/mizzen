/**
 * The versioned verification proof contract (#1189) and the public input an independent
 * verifier may use (#1186).
 *
 * Version 2 is one record for one task: the task and its plan, the input snapshot it ran
 * against, the transaction that changed files, the bounds and output hashes of every check,
 * the reproduced output hashes, the human-review state, and the claims that tie each
 * acceptance criterion to evidence. Version 1 is the existing edit proof in
 * `./edit-audit.ts` and `../edits/proof.ts`; `mizzen edit verify` still reads it, so adding
 * version 2 did not remove the older consumer.
 *
 * Every field describes content, never a machine: paths are relative with forward slashes,
 * checks keep output hashes instead of raw output, and there is no timestamp field. The proof
 * hash in `proofHash` is the SHA-256 of the canonical record without that field, so two
 * identical runs produce the same bytes and the same hash (#1190).
 */
import type { ChangeEnvelope } from "./edit-transaction.ts";
import type { RepositoryIdentity, RepositorySnapshot, SourcePos } from "./source.ts";

/** The proof format this module writes. Version 1 remains readable through the edit proof path. */
export const VERIFICATION_PROOF_VERSION = 2;

/** One source span, 1-based lines and columns, the end inclusive. */
export interface VerificationSpan {
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
}

/** How one acceptance criterion is proved: by a check, or only by a person. */
export type VerificationMode = "check" | "human";

/** One criterion in a verification plan, with the check, fixture, and expected evidence it names. */
export interface VerificationPlanEntry {
  /** The criterion id from the task contract. */
  readonly criterion: string;
  /** What must be true, copied from the task contract. */
  readonly statement: string;
  /** `check` can pass automatically; `human` never can. */
  readonly mode: VerificationMode;
  /** The check that proves the criterion, for `check` mode. */
  readonly check?: string;
  /** The site-relative fixture the check reads or changes. */
  readonly fixture: string;
  /** The evidence a passing result must contain, in one sentence. */
  readonly expected: string;
  /**
   * The criterion's own knowledge status, when it rests on an `unknown` or `unverified` claim. Such a criterion is
   * never proved, whatever its check reports, and its claim names what would settle it.
   */
  readonly knowledge?: "unknown" | "unverified";
  /** What a knowledge criterion still needs: the evidence to supply, or a required human review. */
  readonly needs?: {
    readonly evidence?: string;
    readonly review?: boolean;
  };
}

/** Why a criterion could not be planned. A plan with any problem cannot prove its task. */
export interface VerificationPlanProblem {
  readonly criterion: string;
  readonly code: string;
  readonly message: string;
}

/** The plan built from a task: one entry per acceptance criterion, in contract order. */
export interface VerificationPlan {
  readonly version: 1;
  readonly task: string;
  readonly snapshot: string;
  readonly entries: readonly VerificationPlanEntry[];
  readonly problems: readonly VerificationPlanProblem[];
}

/** How one check ended. `unrun` is explicit so a missing run is never read as a pass. */
export type VerificationCheckStatus = "passed" | "failed" | "timed-out" | "rejected" | "unrun";

/** The bounds a check ran under. */
export interface VerificationLimits {
  readonly timeoutMs: number;
  readonly memoryMb: number;
  readonly network: "allow" | "deny";
  /** `sandbox` means the check's working folder was a fresh temporary folder. */
  readonly paths: "sandbox";
}

/** One bounded check, linked to the task, snapshot, and commit it ran for. */
export interface VerificationCheck {
  /** Stable check id, unique in the proof. */
  readonly id: string;
  /** The acceptance criterion this check proves. */
  readonly criterion: string;
  /** The task id the check ran for. */
  readonly task: string;
  /** The input snapshot id the check ran against. */
  readonly snapshot: string;
  /** The commit the check ran at. */
  readonly commit: string;
  readonly status: VerificationCheckStatus;
  /** The command, without machine-local paths. */
  readonly command: readonly string[];
  /** SHA-256 of what the check printed. */
  readonly outputHash: string;
  /** SHA-256 of the output the check expected, when it compares one. */
  readonly expectedHash?: string;
  readonly limits: VerificationLimits;
  /** Where a failing example lives, when the check read a source snippet. */
  readonly span?: VerificationSpan & { readonly file: string };
  /** One stable sentence about a failure; never raw output. */
  readonly detail?: string;
}

/** One file the transaction changed. A `null` hash means the file was absent on that side. */
export interface VerificationChange {
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
}

/** A comparison of the files before and after the task. */
export interface VerificationScope {
  readonly allowed: readonly string[];
  readonly expected: readonly string[];
  /** Every changed file, sorted by path. */
  readonly changes: readonly VerificationChange[];
  /** Changed files the task scope did not allow. */
  readonly outOfScope: readonly string[];
  /** Changed files the task did not say it would change. */
  readonly unexpected: readonly string[];
  readonly ok: boolean;
}

/** One kind of stable reference a task may remove or redirect. */
export type VerificationReferenceKind = "url" | "block" | "redirect";

/** One reference problem. */
export interface VerificationReferenceIssue {
  readonly code: string;
  readonly kind: VerificationReferenceKind;
  readonly ref: string;
  readonly message: string;
}

/** The before-and-after reference check (#1185). */
export interface VerificationReferences {
  readonly ok: boolean;
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly invalid: readonly string[];
  readonly issues: readonly VerificationReferenceIssue[];
}

/** One difference between the recorded build and the reproduced build. */
export interface VerificationDifference {
  readonly category: "inputs" | "config" | "tools" | "environment" | "outputs";
  readonly path: string;
  readonly before?: string;
  readonly after?: string;
}

/** The reproduced output hashes and the differences that explain them (#1182). */
export interface VerificationOutputs {
  /** SHA-256 of the task's four input hashes. */
  readonly inputHash: string;
  readonly tool: { readonly expected: string; readonly actual: string };
  readonly expectedHash: string;
  readonly actualHash: string;
  readonly match: boolean;
  readonly explained: readonly VerificationDifference[];
  /** Differences no declared input, config, tool, or environment value explains. */
  readonly unexplained: readonly VerificationDifference[];
}

/** The human review state. A `human` criterion is proved only by `approved`. */
export type VerificationHumanStatus = "not-required" | "pending" | "approved" | "rejected";

/** The review evidence the proof keeps; the reviewer is optional so a proof never needs a name. */
export interface VerificationHumanReview {
  readonly status: VerificationHumanStatus;
  readonly criteria: readonly string[];
  readonly reviewer?: string;
}

/** One piece of evidence a claim may cite. */
export type VerificationEvidence =
  | { readonly kind: "file"; readonly path: string; readonly hash: string }
  | { readonly kind: "record"; readonly path: string; readonly hash: string }
  | { readonly kind: "span"; readonly path: string; readonly hash: string; readonly span: VerificationSpan }
  | {
      readonly kind: "check";
      readonly id: string;
      readonly status: VerificationCheckStatus;
      readonly outputHash: string;
    }
  | {
      readonly kind: "human";
      readonly criterion: string;
      readonly status: VerificationHumanStatus;
      readonly reviewer?: string;
    };

/** How one claim stands. */
export type VerificationClaimStatus = "proved" | "failed" | "unproven" | "needs-review";

/** One result claim, tied to evidence or to the evidence it is missing (#1180). */
export interface VerificationClaim {
  readonly id: string;
  readonly criterion: string;
  readonly statement: string;
  readonly status: VerificationClaimStatus;
  readonly evidence: readonly VerificationEvidence[];
  /** What the claim needs but does not have; empty only when the claim is proved. */
  readonly missing: readonly string[];
}

/** The transaction that produced the result: where it started, where it ended, and every changed file. */
export interface VerificationTransaction {
  /** SHA-256 over the task, snapshot, commits, and changed files. */
  readonly id: string;
  readonly commit: string;
  readonly base: string;
  readonly files: readonly VerificationChange[];
}

/** The task part of a proof: its identity and its planned criteria. */
export interface VerificationTask {
  readonly id: string;
  readonly goal: string;
  readonly criteria: readonly VerificationPlanEntry[];
}

/** The release package the receipt is bound to (#1191). */
export interface VerificationPackage {
  readonly commit: string;
  readonly tarballSha256: string;
  readonly ci: "passed" | "failed" | "unknown";
}

/** What the proof as a whole supports. A success result is never written over another verdict. */
export type VerificationVerdict = "proved" | "incomplete" | "failed";

/** The versioned proof record. */
export interface VerificationProof {
  readonly version: typeof VERIFICATION_PROOF_VERSION;
  readonly task: VerificationTask;
  readonly snapshot: {
    readonly content: string;
    readonly data: string;
    readonly config: string;
    readonly tooling: string;
    readonly id: string;
  };
  readonly transaction: VerificationTransaction;
  readonly checks: readonly VerificationCheck[];
  readonly outputs: VerificationOutputs;
  readonly humanReview: VerificationHumanReview;
  readonly claims: readonly VerificationClaim[];
  readonly scope: VerificationScope;
  readonly references: VerificationReferences;
  readonly package?: VerificationPackage;
  readonly verdict: VerificationVerdict;
  /** SHA-256 of the canonical record without this field. */
  readonly proofHash: string;
}

/** One check's public result, supplied by a verifier that reran it. */
export interface VerificationCheckEvidence {
  readonly status: VerificationCheckStatus;
  readonly outputHash: string;
}

/** The public inputs an independent verifier may use besides the proof itself (#1186). */
export interface VerificationPublicInput {
  readonly commit?: string;
  readonly tarballSha256?: string;
  readonly ci?: "passed" | "failed" | "unknown";
  /** Site-relative path to the SHA-256 before the task, or `null` when absent. */
  readonly before?: Readonly<Record<string, string | null>>;
  /** Site-relative path to the SHA-256 after the task, or `null` when absent. */
  readonly files?: Readonly<Record<string, string | null>>;
  /** Check results from a rerun, by check id. */
  readonly checks?: Readonly<Record<string, VerificationCheckEvidence>>;
  /** The whole-output hash a verifier computed. */
  readonly outputHash?: string;
  /** Per-file output hashes a verifier computed. */
  readonly outputs?: Readonly<Record<string, string>>;
  readonly humanReview?: {
    readonly status: VerificationHumanStatus;
    readonly reviewer?: string;
  };
}

/** One reason an independent verification did not prove the result. */
export interface VerificationFailure {
  readonly code: string;
  readonly message: string;
  readonly path?: string;
}

/** What an independent verifier rechecked, and whether it agrees with the producer. */
export interface IndependentVerification {
  readonly ok: boolean;
  /** The verdict the evidence supports, never the one the producer wrote. */
  readonly verdict: VerificationVerdict;
  readonly producerVerdict: VerificationVerdict;
  readonly agrees: boolean;
  readonly proofHash: "matched" | "mismatched";
  readonly checked: {
    readonly files: number;
    readonly checks: number;
    readonly outputs: boolean;
    readonly humanReview: boolean;
    readonly package: boolean;
  };
  readonly failures: readonly VerificationFailure[];
}

/** The result of binding a receipt to its commit, tarball, CI result, and inputs (#1191). */
export interface ReceiptVerification {
  readonly ok: boolean;
  readonly tarballSha256: string;
  readonly failures: readonly VerificationFailure[];
}

/** The public contract check one conformance case runs. */
export type ChangeConformanceKind = "envelope" | "bundle";

/** The outcome one fixture must produce. An unknown value runs nothing and fails as unexecuted. */
export type ChangeConformanceExpectation =
  | "valid"
  | "invalid"
  | "tampered"
  | "visibility-restricted"
  | "version-mismatch";

/** How one conformance case ended. `missing` and `unexecuted` are failures, never a silent pass. */
export type ChangeConformanceStatus = "passed" | "failed" | "missing" | "unexecuted";

/** One reason a manifest or a fixture was refused. */
export interface ChangeConformanceProblem {
  /** JSON Pointer into the manifest, or `""` for the case as a whole. */
  readonly path: string;
  /** Stable identifier, such as `change-conformance.missing`. */
  readonly code: string;
  /** What is wrong and what to do next, in one sentence. */
  readonly message: string;
}

/** One case the runner must execute. */
export interface ChangeConformanceCase {
  /** Stable id, unique in the manifest. */
  readonly id: string;
  readonly kind: ChangeConformanceKind | string;
  readonly expectation: ChangeConformanceExpectation | string;
  /** Fixture path relative to the manifest, with forward slashes and no `..` segment. */
  readonly fixture: string;
  /** Stable codes the fixture must report, when the case names them. */
  readonly codes?: readonly string[];
}

/** The versioned fixture manifest a project checks in. */
export interface ChangeConformanceManifest {
  readonly version: 1;
  readonly cases: readonly ChangeConformanceCase[];
}

/** One case's result, with the public path, codes, and positioned problems and no fixture content. */
export interface ChangeConformanceCaseResult {
  readonly id: string;
  readonly kind: string;
  readonly expectation: string;
  readonly fixture: string;
  readonly status: ChangeConformanceStatus;
  /** Sorted, unique diagnostic codes the check reported. */
  readonly codes: readonly string[];
  readonly problems: readonly ChangeConformanceProblem[];
}

/** The report a run writes as canonical JSON or as a Markdown table. */
export interface ChangeConformanceReport {
  readonly version: 1;
  /** Every case, sorted by id. */
  readonly cases: readonly ChangeConformanceCaseResult[];
  /** True only when every case passed. */
  readonly passed: boolean;
}

/** A run either has a report or the manifest problems that stopped it. */
export interface ChangeConformanceRunResult {
  readonly report?: ChangeConformanceReport;
  readonly problems: readonly ChangeConformanceProblem[];
}

/**
 * Provenance interoperability (#1603): map the stable source, builder, snapshot, and artifact digests to an
 * in-toto Statement v1 whose predicate is SLSA provenance v1. The mapping is pure and needs no network, clock, or
 * producer state. The contract fixes only the fields this adapter writes and validates; a consumer reads the
 * statement with its own SLSA or in-toto reader.
 */

/** The provenance input format this build writes and reads. Only 1 exists. */
export type ProvenanceInteropVersion = 1;

/** Who produced the artifact, named by a stable URI rather than a host path. */
export interface ProvenanceBuilder {
  /** A URI such as `https://build.example.org/mizzen`; never a local folder. */
  readonly id: string;
}

/** One produced artifact and the digest a reader checks it with. */
export interface ProvenanceArtifact {
  /** The subject name a reader sees, such as a package or tarball name. */
  readonly name: string;
  /** Lowercase SHA-256 of the artifact bytes. */
  readonly sha256: string;
}

/** The input a producer maps to an in-toto/SLSA statement. */
export interface ProvenanceInteropInput {
  readonly version: ProvenanceInteropVersion;
  /** The stable repository, commit, build hash, and the input snapshot the artifact was built from. */
  readonly source: RepositorySnapshot;
  readonly builder: ProvenanceBuilder;
  /** One or more produced artifacts; the statement sorts them by name. */
  readonly artifacts: readonly ProvenanceArtifact[];
}

/** One in-toto subject: an artifact name and its digest. */
export interface ProvenanceSubject {
  readonly name: string;
  readonly digest: { readonly sha256: string };
}

/** One resolved dependency: the source repository at its commit, or the input snapshot. */
export interface ProvenanceResourceDescriptor {
  readonly name: string;
  readonly digest: { readonly gitCommit?: string; readonly sha256?: string };
}

/** The SLSA build definition this adapter writes. */
export interface ProvenanceBuildDefinition {
  readonly buildType: string;
  readonly externalParameters: {
    readonly source: {
      readonly repository: string;
      readonly commit: string;
      readonly build: string;
    };
    readonly snapshot: { readonly id: string };
  };
  /** The repository at its commit, then the input snapshot, in that fixed order. */
  readonly resolvedDependencies: readonly ProvenanceResourceDescriptor[];
}

/** The SLSA run details this adapter writes; no clock value is recorded. */
export interface ProvenanceRunDetails {
  readonly builder: { readonly id: string };
}

/** The SLSA provenance v1 predicate. */
export interface ProvenancePredicate {
  readonly buildDefinition: ProvenanceBuildDefinition;
  readonly runDetails: ProvenanceRunDetails;
}

/** The in-toto Statement v1 whose predicate is SLSA provenance v1. */
export interface ProvenanceStatement {
  readonly _type: "https://in-toto.io/Statement/v1";
  /** Produced artifacts, sorted by name. */
  readonly subject: readonly ProvenanceSubject[];
  readonly predicateType: "https://slsa.dev/provenance/v1";
  readonly predicate: ProvenancePredicate;
}

/** One reason a provenance input was refused. */
export interface ProvenanceProblem {
  /** JSON Pointer to the offending value, such as `/artifacts/1/name`; `""` is the whole document. */
  readonly path: string;
  /** Stable identifier, such as `provenance.duplicate-artifact`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
}

/**
 * The Versioned Verification Receipt (#1599, #1602): one portable record that binds a check, build, edit, test, or
 * publish proposal to the existing proofs it maps, the checks a verifier must find passed, and the build artifacts it
 * produced. A receipt is plain JSON; producing or verifying one reads no clock, network, environment, or producer state.
 */

/** The receipt format only version 1 writes and reads. */
export type VerificationReceiptFormat = 1;

/** What the receipt attests to: one check, build, edit, test, or publish proposal. */
export type VerificationReceiptKind = "build" | "check" | "edit" | "publish" | "test";

/** How one recorded check ended. `unrun` is explicit so a missing run is never read as a pass. */
export type VerificationReceiptCheckStatus = "passed" | "failed" | "skipped" | "unrun";

/** The proposal or task a receipt is bound to. */
export interface VerificationReceiptSubject {
  /** The kind of proposal the receipt attests. */
  readonly kind: VerificationReceiptKind;
  /** The stable id of the check, build, edit, test, or publish proposal. */
  readonly id: string;
  /** The source snapshot the receipt was produced from. */
  readonly snapshot: string;
}

/** One existing proof, mapped into the receipt by reference and byte digest. */
export interface VerificationReceiptProof {
  readonly id: string;
  /** The kind of existing proof this entry maps. */
  readonly kind: VerificationReceiptKind;
  /** A relative path to the proof document, forward slashes, no `..` segment. */
  readonly ref: string;
  /** Lowercase SHA-256 of the proof document's bytes. */
  readonly sha256: string;
}

/** One check result the receipt records. */
export interface VerificationReceiptCheck {
  readonly id: string;
  readonly status: VerificationReceiptCheckStatus;
  /** Lowercase SHA-256 of the check's output. */
  readonly output: string;
}

/** One build artifact the receipt binds by path, byte length, and digest. */
export interface VerificationReceiptArtifact {
  /** A relative path, forward slashes, no `..` segment. */
  readonly path: string;
  /** Lowercase SHA-256 of the artifact's bytes. */
  readonly sha256: string;
  /** Byte length of the artifact. */
  readonly bytes: number;
}

/** The receipt a producer writes and a consumer verifies offline. */
export interface VerificationReceipt {
  readonly version: VerificationReceiptFormat;
  /** SHA-256 of the canonical receipt without `id`; the same input gives the same id. */
  readonly id: string;
  readonly subject: VerificationReceiptSubject;
  /** Every existing proof the receipt maps, sorted by id. */
  readonly proofs: readonly VerificationReceiptProof[];
  /** Every recorded check, sorted by id. */
  readonly checks: readonly VerificationReceiptCheck[];
  /** Every build artifact, sorted by path. */
  readonly artifacts: readonly VerificationReceiptArtifact[];
  /** The check ids a verifier must find passed, sorted by id. */
  readonly required: readonly string[];
}

/** One existing proof a producer hands to the receipt writer; a string is hashed as UTF-8. */
export interface VerificationReceiptProofInput {
  readonly id: string;
  readonly kind: VerificationReceiptKind;
  readonly ref: string;
  readonly content: string | Uint8Array;
}

/** One check a producer hands to the receipt writer; a string output is hashed as UTF-8. */
export interface VerificationReceiptCheckInput {
  readonly id: string;
  readonly status: VerificationReceiptCheckStatus;
  readonly output: string | Uint8Array;
}

/** One artifact a producer hands to the receipt writer; a string is hashed as UTF-8. */
export interface VerificationReceiptArtifactInput {
  readonly path: string;
  readonly content: string | Uint8Array;
}

/** The unvalidated input a producer passes to `createVerificationReceipt`. */
export interface VerificationReceiptInput {
  readonly subject: VerificationReceiptSubject;
  readonly proofs: readonly VerificationReceiptProofInput[];
  readonly checks: readonly VerificationReceiptCheckInput[];
  readonly artifacts?: readonly VerificationReceiptArtifactInput[];
  /** The check ids that must be present and passed for the receipt to verify. */
  readonly required: readonly string[];
}

/** One reason a receipt or its input was refused. */
export interface VerificationReceiptProblem {
  /** JSON Pointer to the offending value, such as `/checks/1/status`; `""` is the whole document. */
  readonly path: string;
  /** Stable identifier, such as `verification-receipt.missing-check`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
}

/** The result of mapping: the statement only when every field was valid. */
export interface ProvenanceBuildResult {
  readonly statement?: ProvenanceStatement;
  readonly problems: readonly ProvenanceProblem[];
}

/** The result of creating: the receipt only when every input value passed. */
export interface VerificationReceiptCreateResult {
  readonly receipt?: VerificationReceipt;
  readonly problems: readonly VerificationReceiptProblem[];
}

/** The result of reading or verifying: the receipt only when every check passed. */
export interface VerificationReceiptReadResult {
  readonly receipt?: VerificationReceipt;
  readonly problems: readonly VerificationReceiptProblem[];
}

/** The result of verifying a receipt and its artifact bytes offline. */
export interface VerificationReceiptVerification extends VerificationReceiptReadResult {
  readonly ok: boolean;
}

/** One changed path and the evidence and receipts a public report may cite for it (#1629). */
export interface VerifiedDiffShareLink {
  /** The changed path, relative to the repository root. */
  readonly path: string;
  /** Evidence ids from the change envelope; an absent id marks the change incomplete. */
  readonly evidence: readonly string[];
  /** Verification receipt ids; an absent id marks the change incomplete. */
  readonly receipts: readonly string[];
}

/**
 * Everything a producer hands to the Shareable Verified Semantic Diff: the verified change, the actual snapshot
 * bytes it names, the receipts, the evidence links, and the paths that may appear in public output.
 *
 * `base` and `target` are the content of every file in the change's snapshots that a report needs to read, keyed by
 * the same repository-relative path. A changed path must have content on the side it exists; an unchanged path may
 * omit it. Every supplied content hashes to the value its snapshot records, so the report is built against the bytes
 * the change attests, not a second copy of them.
 */
export interface VerifiedDiffShareInput {
  /** `VERIFIED_DIFF_SHARE_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** The verified change the report describes. */
  readonly change: ChangeEnvelope;
  /** Actual before bytes, path to text content. */
  readonly base: Readonly<Record<string, string>>;
  /** Actual after bytes, path to text content. */
  readonly target: Readonly<Record<string, string>>;
  /** The receipts a public report may link. */
  readonly receipts: readonly VerificationReceipt[];
  /** The evidence and receipts that back each changed path. */
  readonly links: readonly VerifiedDiffShareLink[];
  /** The changed paths a public report may name; every other path is withheld. */
  readonly public: readonly string[];
}

/** One semantic section difference in a changed Markdown file. */
export interface VerifiedDiffShareSection {
  readonly kind: "added" | "removed" | "changed" | "moved";
  /** The heading as written, without a trailing custom id. */
  readonly heading: string;
  /** The explicit or slugged section id. */
  readonly id: string;
  /** The 1-based line where the section starts on the side it appears. */
  readonly line: number;
  /** The section text before the change, for removed, changed, and moved sections. */
  readonly before?: string;
  /** The section text after the change, for added, changed, and moved sections. */
  readonly after?: string;
}

/** One evidence record a public report may link. */
export interface VerifiedDiffShareEvidence {
  readonly id: string;
  /** A repository-relative path or an `https:` URL; never an absolute path or a URL with credentials. */
  readonly ref: string;
  /** The snapshot id the evidence was produced against. */
  readonly snapshot: string;
}

/** One changed path in the public report. */
export interface VerifiedDiffShareChange {
  readonly path: string;
  readonly kind: "added" | "removed" | "changed";
  /** Where to read the change; the span is present only for the envelope's own source path. */
  readonly source: {
    readonly path: string;
    readonly span?: SourcePos;
  };
  /** The SHA-256 before the change, absent when the path is added. */
  readonly before?: string;
  /** The SHA-256 after the change, absent when the path is removed. */
  readonly after?: string;
  /** The Markdown section differences, in `added`, `removed`, `changed`, `moved` order; empty for other files. */
  readonly sections: readonly VerifiedDiffShareSection[];
  /** Target headings that did not change, in document order. */
  readonly unchangedSections: readonly string[];
  readonly evidence: readonly VerifiedDiffShareEvidence[];
  /** The receipt ids a reader may open; unknown ids are in `missing` instead. */
  readonly receipts: readonly string[];
  /** Whether every cited evidence and receipt resolved. */
  readonly complete: boolean;
  /** What the report could not resolve, such as `evidence:test-install`; empty only when complete. */
  readonly missing: readonly string[];
}

/** One path the report carries over unchanged, with the hash both snapshots agree on. */
export interface VerifiedDiffShareUnchanged {
  readonly path: string;
  readonly hash: string;
}

/** The public report: deterministic, free of timestamps, absolute paths, and private paths. */
export interface VerifiedDiffShareReport {
  /** `VERIFIED_DIFF_SHARE_VERSION`; this release writes only 1. */
  readonly version: 1;
  /** SHA-256 of the canonical report without `id`. */
  readonly id: string;
  /** The repository the report describes; `path` is present only when the envelope's source path is public. */
  readonly source: {
    readonly repository: RepositoryIdentity;
    readonly path?: string;
  };
  /** The change's base snapshot id. */
  readonly base: string;
  /** The change's target snapshot id. */
  readonly target: string;
  /** Whether every public change resolved its evidence and receipts. */
  readonly complete: boolean;
  /** Changed public paths, sorted by path. */
  readonly changes: readonly VerifiedDiffShareChange[];
  /** Unchanged public paths, sorted by path. */
  readonly unchanged: readonly VerifiedDiffShareUnchanged[];
  /** How many snapshot paths were left out because they are not public. */
  readonly withheld: number;
}

/** One reason a shareable diff was refused. */
export interface VerifiedDiffShareProblem {
  /** JSON Pointer to the offending value, such as `/links/0/path`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `verified-diff-share.missing-content`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
}

/** The result of building: the report only when every input value passed. */
export interface VerifiedDiffShareResult {
  readonly report?: VerifiedDiffShareReport;
  readonly problems: readonly VerifiedDiffShareProblem[];
}
