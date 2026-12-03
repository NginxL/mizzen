/**
 * The coordinated multi-repository change-set contract (#1774-#1835).
 *
 * A change set names its goal, every repository with a pinned identity and snapshot, the dependency edges between the
 * repositories, the policy a reader must satisfy, and the acceptance criteria that prove the whole set. Each repository
 * has exactly one change: the files it scopes, the patches that produce its proposal, the checks that prove it, and the
 * evidence it explicitly cites. A patch is plain before-and-after text, so staging a proposal never reads or writes a
 * file.
 *
 * Every identity is content-derived and every order is derived from the dependency graph with a stable tie-break, so the
 * same manifest gives the same order, proposals, and verification on every machine. Nothing here reads a clock or a
 * network, and no function creates a pull request or applies a patch.
 */
import type { RepositoryIdentity } from "./source.ts";
import type { TaskAcceptanceCriterion, TaskProblem } from "./task.ts";

/** The change-set format version. Only 1 exists. */
export type ChangeSetVersion = 1;

/** The classification a repository or an evidence link carries. */
export type ChangeSetClassification = "public" | "internal" | "restricted" | "secret";

/** The outcome one declared check reported. */
export type ChangeSetCheckStatus = "passed" | "failed" | "skipped";

/** One repository the change set names, with a stable identity and a frozen snapshot. */
export interface ChangeSetRepository {
  /** The repository id, commit, and build hash; a change names this id and nothing else. */
  readonly identity: RepositoryIdentity;
  /** Human display name. It may repeat; it is never an identity. */
  readonly name: string;
  /** Repository folder. It may repeat; it is never an identity. */
  readonly path: string;
  /** The snapshot the repository was read at. */
  readonly snapshot: string;
  /** The highest classification of the repository's own content. */
  readonly classification: ChangeSetClassification;
}

/** One file a repository change replaces. Both sides are exact text, so a stale patch is detected without a file read. */
export interface ChangeSetFilePatch {
  /** Repository-relative path with forward slashes. */
  readonly file: string;
  /** The file's text before the proposal. */
  readonly before: string;
  /** The file's text after the proposal. */
  readonly after: string;
}

/** One check a repository declares, and the outcome the caller recorded. */
export interface ChangeSetCheck {
  readonly id: string;
  readonly status: ChangeSetCheckStatus;
}

/** One repository's part of the change set. */
export interface ChangeSetChange {
  /** The id of the repository this change belongs to. */
  readonly repository: string;
  /** The proposed title, reused by the pull-request plan. */
  readonly title: string;
  /** Repository-relative files or paths the change touches. */
  readonly scope: readonly string[];
  /** Repository ids whose proposals must be applied before this one. */
  readonly dependsOn: readonly string[];
  /** The exact file patches that make up this repository's atomic proposal. */
  readonly patches: readonly ChangeSetFilePatch[];
  /** The checks that prove this repository's part. */
  readonly checks: readonly ChangeSetCheck[];
  /** Evidence ids this change explicitly cites. */
  readonly evidence: readonly string[];
  /** The unified diff a reviewer reads, computed by the caller. */
  readonly diff: string;
}

/** One evidence link and where it lives, so a context pack can name it without copying it. */
export interface ChangeSetEvidence {
  readonly id: string;
  /** The repository that owns the evidence. */
  readonly repository: string;
  /** Repository-relative evidence path. */
  readonly path: string;
  readonly classification: ChangeSetClassification;
}

/** Who may read cited evidence, and where the resulting actions may run. */
export interface ChangeSetPolicy {
  /** The highest classification a reader of a repository pack may see. */
  readonly clearance: ChangeSetClassification;
  /** Pull-request creation and merge happen only in an approved host action. */
  readonly approval: "host";
}

/** The versioned manifest a caller provides. */
export interface ChangeSetManifest {
  readonly version: ChangeSetVersion;
  readonly goal: string;
  /** Every participating repository, in caller order. */
  readonly repositories: readonly ChangeSetRepository[];
  /** Exactly one change per repository. */
  readonly changes: readonly ChangeSetChange[];
  /** Every evidence link a change may cite. */
  readonly evidence: readonly ChangeSetEvidence[];
  readonly policy: ChangeSetPolicy;
  /** The criteria that prove the whole set. */
  readonly acceptance: readonly TaskAcceptanceCriterion[];
}

/** A parsed manifest, or every reason it was refused. */
export interface ChangeSetParseResult {
  readonly changeSet?: ChangeSetManifest;
  readonly problems: readonly TaskProblem[];
}

/** The dependency order, with cycles kept out of it. */
export interface ChangeSetOrderResult {
  readonly version: ChangeSetVersion;
  /** Repository ids in dependency order, smaller id first among equal prerequisites. */
  readonly order: readonly string[];
  /** Repository ids that could not be ordered because of a cycle or a dependency on one, sorted. */
  readonly blocked: readonly string[];
  readonly problems: readonly TaskProblem[];
}

/** One authorized evidence link in a repository pack. */
export interface ChangeSetContextEvidence {
  readonly id: string;
  readonly repository: string;
  readonly path: string;
}

/** One omitted evidence link: its id and why, never its path or content. */
export interface ChangeSetEvidenceOmission {
  readonly id: string;
  readonly reason: string;
}

/** One repository's isolated context pack. */
export interface ChangeSetRepositoryContext {
  readonly repository: string;
  readonly snapshot: string;
  /** This repository's own scoped files, sorted. */
  readonly files: readonly string[];
  /** Explicitly cited evidence the reader may see, sorted by id. */
  readonly evidence: readonly ChangeSetContextEvidence[];
  /** Cited evidence the reader may not see. No path crosses the boundary. */
  readonly omitted: readonly ChangeSetEvidenceOmission[];
}

/** Every repository's isolated pack. */
export interface ChangeSetContexts {
  readonly version: ChangeSetVersion;
  readonly contexts: readonly ChangeSetRepositoryContext[];
}

/** How one repository's proposal stands. */
export type ChangeSetProposalStatus = "ready" | "failed" | "stale";

/** One proposed file, with the hashes on both sides. */
export interface ChangeSetProposalFile {
  readonly file: string;
  readonly beforeHash: string;
  readonly afterHash: string;
}

/** One repository's atomic proposal. A failed proposal lists no applied files. */
export interface ChangeSetProposal {
  readonly version: ChangeSetVersion;
  /** SHA-256 over the repository identity, snapshot, and patches. */
  readonly id: string;
  readonly repository: RepositoryIdentity;
  readonly snapshot: string;
  readonly title: string;
  readonly status: ChangeSetProposalStatus;
  /** Empty when the proposal failed; never partially applied. */
  readonly files: readonly ChangeSetProposalFile[];
  readonly diff: string;
  /** Every repository's status, so a partial failure is visible from any proposal. */
  readonly related: readonly { readonly repository: string; readonly status: ChangeSetProposalStatus }[];
  readonly problems: readonly TaskProblem[];
}

/** Every proposal a manifest staged. */
export interface ChangeSetProposalResult {
  readonly version: ChangeSetVersion;
  /** Sorted by repository id. */
  readonly proposals: readonly ChangeSetProposal[];
  readonly problems: readonly TaskProblem[];
}

/** How one repository's verification stands. */
export type ChangeSetVerificationState = "verified" | "failed" | "blocked";

/** One repository's verification row. */
export interface ChangeSetVerificationEntry {
  readonly repository: string;
  readonly state: ChangeSetVerificationState;
  /** Dependency ids that have no verified proposal. */
  readonly missing: readonly string[];
  /** The checks as they were declared. */
  readonly checks: readonly ChangeSetCheck[];
  readonly reason: string;
}

/** The whole set's verification. */
export interface ChangeSetVerification {
  readonly version: ChangeSetVersion;
  /** True only when every repository is verified and every check-bearing criterion passed. */
  readonly ready: boolean;
  readonly entries: readonly ChangeSetVerificationEntry[];
  readonly problems: readonly TaskProblem[];
}

/** One host action the plan asks an approved host to run; it is never executed here. */
export interface ChangeSetHostAction {
  readonly action: "pull-request" | "merge";
  readonly requires: "approval";
  readonly executed: false;
}

/** One repository's pull-request proposal. */
export interface ChangeSetPullRequestPlan {
  readonly repository: string;
  /** Proposed title, from the repository's change. */
  readonly title: string;
  readonly scope: readonly string[];
  /** Evidence the reviewer may read; a denied link is only named in `withheld`. */
  readonly evidence: readonly ChangeSetContextEvidence[];
  readonly withheld: readonly string[];
  /** Repository ids whose plans must land first. */
  readonly dependsOn: readonly string[];
  readonly base: RepositoryIdentity;
  readonly snapshot: string;
  readonly status: "ready" | "blocked";
  readonly create: ChangeSetHostAction;
  readonly merge: ChangeSetHostAction;
}

/** Every repository's proposal plan. */
export interface ChangeSetPullRequestPlans {
  readonly version: ChangeSetVersion;
  readonly ready: boolean;
  /** Sorted by repository id. */
  readonly plans: readonly ChangeSetPullRequestPlan[];
  readonly problems: readonly TaskProblem[];
}

/** How one repository's proposal and verification stand in a persisted run. */
export interface ChangeSetRepositoryState {
  readonly repository: string;
  readonly identity: RepositoryIdentity;
  readonly snapshot: string;
  readonly proposal: "pending" | "ready" | "failed";
  readonly verification: "pending" | "verified" | "failed" | "blocked";
  /** True only when the verified proposal is applied, so a resume never applies it again. */
  readonly applied: boolean;
}

/** The durable state of one change set. */
export interface ChangeSetRunState {
  readonly version: ChangeSetVersion;
  /** The manifest id the state belongs to; a state from another manifest is refused. */
  readonly changeSet: string;
  readonly repositories: readonly ChangeSetRepositoryState[];
}

/** What a resume does for one repository. */
export interface ChangeSetResumeAction {
  readonly repository: string;
  readonly action: "skip" | "propose" | "verify" | "blocked";
  readonly reason: string;
}

/** The state after a resume and the action each repository needs. */
export interface ChangeSetResume {
  readonly version: ChangeSetVersion;
  readonly state: ChangeSetRunState;
  readonly actions: readonly ChangeSetResumeAction[];
  /** Always empty: a healthy applied repository is skipped, never re-proposed or reapplied. */
  readonly reapplied: readonly string[];
  readonly problems: readonly TaskProblem[];
}

/** One proposal that no longer matches its repository's pinned snapshot. */
export interface ChangeSetStaleProposal {
  readonly repository: string;
  readonly from: RepositoryIdentity;
  readonly to: RepositoryIdentity;
  readonly fromSnapshot: string;
  readonly toSnapshot: string;
}

/** What a base-snapshot change did to old proposals. */
export interface ChangeSetInvalidation {
  readonly version: ChangeSetVersion;
  /** Repository ids whose proposal or dependency moved, sorted. */
  readonly invalidated: readonly string[];
  readonly stale: readonly ChangeSetStaleProposal[];
  /** Old proposals that still match their repository and no invalidated dependency. */
  readonly valid: readonly ChangeSetProposal[];
  readonly problems: readonly TaskProblem[];
}
