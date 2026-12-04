/**
 * Explicit knowledge status: how far a page, a record, or one of its fields can be trusted, and the scope that
 * limits the claim. The five statuses have distinct meanings and distinct schema values, and none of them is the
 * absence of a declaration: a subject that declares nothing is `missing`, which is reported separately.
 */
import type { RepositorySnapshot, SourcePos } from "./source.ts";

/**
 * How certain a subject is.
 *
 * - `unknown`: nothing establishes the answer either way; the engine must never present it as known.
 * - `unsupported`: the engine or the site cannot represent or perform the thing at all, which is not the same as
 *   not knowing it.
 * - `unverified`: a claim exists but no evidence has confirmed it.
 * - `not-applicable`: the question does not apply to this subject, because it has no such facet.
 * - `out-of-scope`: the answer is known to sit outside what this site declares it is responsible for.
 */
export type KnowledgeStatus = "unknown" | "unsupported" | "unverified" | "not-applicable" | "out-of-scope";

/** The two statuses a verification criterion may rest on and that a proof may never mark verified. */
export type KnowledgeClaimStatus = "unknown" | "unverified";

/** What a declared scope limits the claim to. */
export type KnowledgeScopeKind = "surface" | "behavior" | "platform" | "version";

/** One dimension a declaration is limited to, such as the platform `windows` or the version `v2`. */
export interface KnowledgeScope {
  /** The dimension the limit names. */
  readonly kind: KnowledgeScopeKind;
  /** The value on that dimension, non-empty. */
  readonly value: string;
}

/** Where a declaration points readers for evidence. The value is private until the declaration says otherwise. */
export interface KnowledgeCitation {
  /** The address or identifier of the evidence. */
  readonly value: string;
  /** `true` publishes {@link KnowledgeCitation.value}; absent keeps it private and redacted in public output. */
  readonly public?: boolean;
}

/**
 * One explicit declaration read from front matter or a collection field. The declaration is the author's statement
 * that a subject is not simply documented: {@link KnowledgeDeclaration.status} says how, {@link KnowledgeDeclaration.scope}
 * says where, and {@link KnowledgeDeclaration.span} is the exact place it was written.
 */
export interface KnowledgeDeclaration {
  /** How certain the subject is. */
  readonly status: KnowledgeStatus;
  /** The dimensions the claim is limited to; empty means it applies everywhere. */
  readonly scope: readonly KnowledgeScope[];
  /** Why the subject has this status, in the author's words; private unless `public` is true. */
  readonly rationale?: string;
  /** Where the evidence is; its value is redacted in public output unless the citation is public. */
  readonly citation?: KnowledgeCitation;
  /** `true` publishes the rationale; absent keeps it private and replaces it with a placeholder. */
  readonly public?: boolean;
  /** `YYYY-MM-DD` after which the declaration must be reviewed; the clock is never read to decide this. */
  readonly expires?: string;
  /** The evidence the declaration was written against; a different current value flags it for review. */
  readonly evidence?: string;
  /** The exact source span of the declaration. */
  readonly span: SourcePos;
}

/** Which kind of subject a declaration belongs to. */
export type KnowledgeSubjectKind = "page" | "record";

/** One subject identified without naming its content, so a report can point at it. */
export interface KnowledgeSubject {
  readonly kind: KnowledgeSubjectKind;
  /** The page source path, or `<collection>/<id>` for a record. */
  readonly id: string;
}

/** Whether a subject declares a status at all: `missing` is never one of the five statuses. */
export type KnowledgePresence = "declared" | "missing";

/** A subject's knowledge, with the absence of a declaration kept explicit. */
export interface KnowledgeState {
  readonly presence: KnowledgePresence;
  /** Present exactly when {@link KnowledgeState.presence} is `declared`. */
  readonly declaration?: KnowledgeDeclaration;
}

/** Why a declaration needs review, in a fixed order. */
export type KnowledgeReviewReason = "expired" | "evidence-changed";

/** The review state of one declaration, computed against a fixed reference date and evidence value. */
export interface KnowledgeReview {
  /** True when the declaration must be reviewed before it is trusted again. */
  readonly required: boolean;
  /** Every reason it needs review, in the order expired, evidence-changed. */
  readonly reasons: readonly KnowledgeReviewReason[];
  /** The declaration's expiry date, when it has one. */
  readonly expires?: string;
}

/**
 * The public form of one declaration: the status, its scope, the review state, and the span are always published.
 * The rationale and the citation value appear only when the author marked them public; otherwise each private value
 * is replaced with a fixed placeholder, so no part of it reaches a public output.
 */
export interface KnowledgePublicDeclaration {
  readonly status: KnowledgeStatus;
  readonly scope: readonly KnowledgeScope[];
  /** The rationale, or {@link KnowledgePublicDeclaration.redacted} placeholder; absent when none is written. */
  readonly rationale?: string;
  /** The published citation, or the placeholder; absent when none is written. */
  readonly citation?: string;
  readonly review: {
    readonly required: boolean;
    readonly reasons: readonly KnowledgeReviewReason[];
  };
  /** The declaration's span, `path:line:column-endLine:endColumn`. */
  readonly span: string;
  readonly expires?: string;
  /** True when a private rationale or citation was replaced with its placeholder. */
  readonly redacted: boolean;
}

/** One subject's row in a knowledge report. A row is written for every subject, declared or not. */
export interface KnowledgeReportEntry {
  readonly subject: KnowledgeSubject;
  /** How a subject's declaration is kept in public output, or absent when it declares none. */
  readonly declaration?: KnowledgePublicDeclaration;
  /** The exact span of the declaration, or of the subject when it declares none. */
  readonly span: string;
}

/**
 * One way a subject's knowledge is deficient, with a kind that keeps three cases apart: an explicit `unknown`, a
 * `documentation-gap` for a subject that declares nothing, and `unsupported` for a case the site cannot handle.
 */
export type KnowledgeGapKind = "unknown" | "documentation-gap" | "unsupported";

/** One gap the report names. */
export interface KnowledgeGap {
  readonly subject: KnowledgeSubject;
  readonly kind: KnowledgeGapKind;
  /** The declared status, or `missing` for a documentation gap. */
  readonly status: KnowledgeStatus | "missing";
  /** The declaration's span, or the subject's own span when it declares none. */
  readonly span: string;
  /** True when the declaration that produced this row needs review. */
  readonly review: boolean;
}

/** One count by status, including `missing` for subjects that declare nothing. */
export interface KnowledgeCounts {
  readonly unknown: number;
  readonly unsupported: number;
  readonly unverified: number;
  readonly "not-applicable": number;
  readonly "out-of-scope": number;
  /** Subjects that declare no status at all, kept apart from every declared status. */
  readonly missing: number;
}

/** Where one knowledge report came from. */
export interface KnowledgeReportSource {
  /** The documentation build identity, absent when the report is read outside a build. */
  readonly build?: string;
  /** The explicit as-of date review was measured against, absent when none was set. */
  readonly asOf?: string;
}

/** One versioned knowledge report: every subject's state, the gaps, and the counts. */
export interface KnowledgeReport {
  readonly version: 1;
  readonly source: KnowledgeReportSource;
  /** Every subject, sorted by kind then id. */
  readonly entries: readonly KnowledgeReportEntry[];
  /** Every gap, in report order. */
  readonly gaps: readonly KnowledgeGap[];
  readonly counts: KnowledgeCounts;
}

/** One subject whose presence or declaration changed between two reports. */
export interface KnowledgeChange {
  readonly subject: KnowledgeSubject;
  /** `added`, `removed`, or `changed`; the kind of `changed` is in {@link KnowledgeChange.from} and `.to`. */
  readonly change: "added" | "removed" | "changed";
  /** The earlier presence-or-status, absent for `added`. */
  readonly from?: KnowledgeStatus | "missing";
  /** The later presence-or-status, absent for `removed`. */
  readonly to?: KnowledgeStatus | "missing";
}

/** The comparison of a report with an earlier one. */
export interface KnowledgeComparison {
  readonly version: 1;
  /** The earlier report's build identity, when it had one. */
  readonly baseline?: string;
  /** The later report's build identity, when it has one. */
  readonly current?: string;
  /** Every changed subject, sorted by kind then id. */
  readonly changes: readonly KnowledgeChange[];
  /** The count difference per status, `current` minus `baseline`. */
  readonly delta: KnowledgeCounts;
}

/**
 * The portable knowledge bundle (#1589, #1594): one content-addressed manifest that binds a source snapshot, a
 * graph, an evidence document, a visibility policy, and every data or artifact file a reader needs. The contract
 * stays independent of the engine: `graph` and `evidence` are JSON documents defined by their own versioned
 * contracts, and this bundle only fixes their names, hashes, and visibility. Building or verifying reads no clock,
 * network, environment, or producer state.
 */

/** The Portable Knowledge Bundle format version. Only 1 exists. */
export type KnowledgeBundleVersion = 1;

/** A media type a bundle entry may carry. Executable types are not in the set, so a verifier never loads code. */
export type KnowledgeBundleMediaType =
  | "application/json"
  | "application/pdf"
  | "image/png"
  | "image/svg+xml"
  | "text/html"
  | "text/markdown"
  | "text/plain";

/** Whether a reader outside the policy may use an entry. */
export type KnowledgeBundleEntryVisibility = "public" | "restricted";

/** Who may read this bundle at all. */
export interface KnowledgeBundlePolicy {
  /** `true` when every reader may use the bundle; a public bundle carries no restricted entry. */
  readonly public: boolean;
  /** The audiences an authorized reader must hold; empty exactly when the bundle is public. */
  readonly audiences: readonly string[];
}

/** One file the bundle carries, named by its relative path and hashed by its bytes. */
export interface KnowledgeBundleEntry {
  /** Relative path with forward slashes and no `..` segment. */
  readonly path: string;
  readonly mediaType: KnowledgeBundleMediaType;
  readonly visibility: KnowledgeBundleEntryVisibility;
  /** Lowercase SHA-256 of the entry's bytes. */
  readonly sha256: string;
  /** Byte length of the entry's bytes. */
  readonly bytes: number;
}

/** A named entry with the hash a consumer must find, so changing either side is detectable. */
export interface KnowledgeBundleReference {
  readonly path: string;
  readonly sha256: string;
}

/** The manifest a producer writes and a consumer verifies before using any entry. */
export interface PortableKnowledgeBundle {
  readonly version: KnowledgeBundleVersion;
  /** SHA-256 over the canonical bundle without `id`; the same input gives the same id. */
  readonly id: string;
  /** The stable source identity and snapshot every entry was produced from. */
  readonly source: RepositorySnapshot;
  readonly policy: KnowledgeBundlePolicy;
  /** The graph document, always at `graph.json`. */
  readonly graph: KnowledgeBundleReference;
  /** The evidence document, always at `evidence.json`. */
  readonly evidence: KnowledgeBundleReference;
  /** Build outputs the bundle references, sorted by path. */
  readonly artifacts: readonly KnowledgeBundleReference[];
  /** Every carried file, sorted by path. */
  readonly entries: readonly KnowledgeBundleEntry[];
}

/** One extra data or artifact file a producer hands to the writer. */
export interface KnowledgeBundleFileInput {
  readonly path: string;
  readonly mediaType: KnowledgeBundleMediaType;
  readonly visibility: KnowledgeBundleEntryVisibility;
  /** The bytes to carry; a string is written as UTF-8. */
  readonly content: string | Uint8Array;
}

/** The unvalidated input a producer passes to `buildPortableKnowledgeBundle`. */
export interface PortableKnowledgeBundleInput {
  readonly source: RepositorySnapshot;
  readonly policy: KnowledgeBundlePolicy;
  /** Any JSON object; its canonical JSON is written as `graph.json`. */
  readonly graph: unknown;
  /** Any JSON object; its canonical JSON is written as `evidence.json`. */
  readonly evidence: unknown;
  /** Extra files, such as rendered pages or assets. */
  readonly files?: readonly KnowledgeBundleFileInput[];
  /** Entry paths the bundle references as build artifacts. */
  readonly artifacts?: readonly string[];
}

/** One reason a bundle or its input was refused. */
export interface KnowledgeBundleProblem {
  /** JSON Pointer to the offending value, such as `/entries/2/path`; `""` is the whole document. */
  readonly path: string;
  /** Stable identifier, such as `knowledge-bundle.duplicate-path`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
}

/** The result of building: the manifest and every byte it names, or every problem and neither. */
export interface KnowledgeBundleBuildResult {
  readonly bundle?: PortableKnowledgeBundle;
  /** The bundle's files, including `knowledge-bundle.json`, keyed by relative path. */
  readonly files?: ReadonlyMap<string, Uint8Array>;
  readonly problems: readonly KnowledgeBundleProblem[];
}

/** The result of reading or verifying: the manifest only when every check passed. */
export interface KnowledgeBundleReadResult {
  readonly bundle?: PortableKnowledgeBundle;
  readonly problems: readonly KnowledgeBundleProblem[];
}

/**
 * The Independent Read-only Consumer SDK (#1615, #1617, #1622): read one bundle directory, verify every byte it
 * names, and compare two verified snapshots. Reading never writes, renders, or touches the network, and the diff
 * keeps a fixed field and path order, so two consumers see the same report.
 */

/** How one manifest value or entry changed between two snapshots. */
export type KnowledgeSnapshotChangeKind = "added" | "removed" | "changed";

/** One scalar manifest field whose value differs between two snapshots. */
export interface KnowledgeSnapshotFieldChange {
  /** Stable field name, such as `source.snapshot`, `policy.public`, or `graph.sha256`. */
  readonly path: string;
  readonly change: KnowledgeSnapshotChangeKind;
  /** The earlier value, absent for `added`. */
  readonly from?: string;
  /** The later value, absent for `removed`. */
  readonly to?: string;
}

/** One bundle entry added, removed, or changed between two snapshots. */
export interface KnowledgeSnapshotEntryChange {
  /** The bundle-relative entry path. */
  readonly path: string;
  readonly change: KnowledgeSnapshotChangeKind;
  /** The earlier entry, absent for `added`. */
  readonly from?: KnowledgeBundleEntry;
  /** The later entry, absent for `removed`. */
  readonly to?: KnowledgeBundleEntry;
}

/** The deterministic comparison of two verified bundle snapshots. */
export interface KnowledgeSnapshotDiff {
  /** The consumer SDK format version. */
  readonly version: 1;
  /** The earlier snapshot id. */
  readonly baseline: string;
  /** The later snapshot id. */
  readonly current: string;
  /** True when no field and no entry differs. */
  readonly identical: boolean;
  /** Changed manifest fields, sorted by field name. */
  readonly fields: readonly KnowledgeSnapshotFieldChange[];
  /** Changed entries, sorted by path. */
  readonly entries: readonly KnowledgeSnapshotEntryChange[];
}

/** The result of reading or verifying one bundle directory through the consumer SDK. */
export interface KnowledgeSnapshotReadResult {
  /** The consumer SDK format version. */
  readonly version: 1;
  readonly bundle?: PortableKnowledgeBundle;
  readonly problems: readonly KnowledgeBundleProblem[];
}
