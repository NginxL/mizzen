/**
 * The editorial workflow contract: which pages are drafts, in review, approved, or scheduled for publication, who
 * owns and reviews them, what a reviewer said about which source block, and when a page stops publishing.
 *
 * The state, approvals, and comments live in `editorial.lock.json` at the site root, keyed by the page's source path
  * (the same path `blocks.lock.json` records). The page's own front matter may declare `schedule`, `expires`,
 * `destination`, and `preview`; it never declares a state, an approval, or a comment, so a page cannot approve itself.
 *
 * Nothing here carries review text into a published artifact: a published page exposes only comment counts, and the
 * queue excludes every comment body and author.
 */
import type { SourcePos } from "./source.ts";

/** The editorial states a page moves through. `scheduled` is approved content waiting for its publish time. */
export type EditorialState = "draft" | "in-review" | "changes-requested" | "approved" | "scheduled";

/** The editorial keys a page may declare in front matter. */
export interface EditorialFrontMatter {
  /** The day the page may publish, `YYYY-MM-DD`. */
  readonly schedule?: string;
  /** The day the page stops publishing, `YYYY-MM-DD`. */
  readonly expires?: string;
  /** Where an expired page sends readers: a path on the site or an `https` URL. Absent leaves a tombstone. */
  readonly destination?: string;
  /** A request to show the page in a preview build. A public build ignores it. */
  readonly preview?: boolean;
}

/** One recorded state change: who moved the page, when the input says it happened, and against which content. */
export interface EditorialTransitionRecord {
  /** The state the page held before the change. */
  readonly from: EditorialState;
  /** The state it holds after the change. */
  readonly to: EditorialState;
  /** The identity that moved it. */
  readonly actor: string;
  /** The roles the actor held, when the input named any. */
  readonly roles?: readonly string[];
  /** The time input, `YYYY-MM-DD`; never read from a clock. */
  readonly at: string;
  /** Why the page moved. */
  readonly reason?: string;
  /** SHA-256 of the page's Markdown body at the transition, when the caller recorded one. */
  readonly snapshot?: string;
}

/** One approval or change request a reviewer recorded for a page. */
export interface EditorialApproval {
  /** The reviewer's identity. */
  readonly actor: string;
  /** The roles the reviewer held, when the input named any. */
  readonly roles?: readonly string[];
  /** The time input, `YYYY-MM-DD`. */
  readonly at: string;
  /** `approved` counts toward publication; `changes-requested` sends the page back. */
  readonly decision: "approved" | "changes-requested";
  /** Why the reviewer decided. */
  readonly reason?: string;
  /** SHA-256 of the page's Markdown body the reviewer saw; an approval covers only that content. */
  readonly snapshot?: string;
}

/** One review comment, bound to a page, a block, and a source span. Its text is private. */
export interface EditorialComment {
  /** The comment's id, unique on the page. */
  readonly id: string;
  /** The reviewer's identity. */
  readonly author: string;
  /** The comment text. It never reaches a published artifact. */
  readonly body: string;
  /** The id of the block the comment is about. */
  readonly block: string;
  /** Where in the page source the comment points. */
  readonly span?: SourcePos;
  /** The time input, `YYYY-MM-DD`. */
  readonly at?: string;
  /** The block's fingerprint when the comment was written; a differing block makes the comment stale. */
  readonly fingerprint?: string;
  /** True only when a person resolved it; a changed or removed block never sets this. */
  readonly resolved?: boolean;
}

/** One page's editorial record in `editorial.lock.json`. */
export interface EditorialEntry {
  /** The page's source path, as `Page.source.file` writes it. */
  readonly page: string;
  /** The state the page holds now. */
  readonly state: EditorialState;
  /** The page's owner; absent falls back to the resolved policy. */
  readonly owner?: string;
  /** Reviewers the page names on top of the policy's. */
  readonly reviewers?: readonly string[];
  /** The approvals and change requests recorded for the page. */
  readonly approvals?: readonly EditorialApproval[];
  /** The review comments attached to the page. */
  readonly comments?: readonly EditorialComment[];
  /** The day the page may publish, `YYYY-MM-DD`; front matter wins when it also sets one. */
  readonly schedule?: string;
  /** The day the page stops publishing, `YYYY-MM-DD`. */
  readonly expires?: string;
  /** Where an expired page sends readers. */
  readonly destination?: string;
  /** A request to show the page in a preview build. A public build ignores it. */
  readonly preview?: boolean;
  /** Every state change recorded for the page, oldest first. */
  readonly history?: readonly EditorialTransitionRecord[];
}

/** The whole lock file: every page under editorial review. */
export interface EditorialLock {
  /** The format version; only 1 exists. */
  readonly version: 1;
  /** The page records, in file order. */
  readonly pages: readonly EditorialEntry[];
}

/** What the resolved policy says a page needs before it may publish. */
export interface EditorialReviewPolicy {
  /** The owner, when the policy names one. */
  readonly owner?: string;
  /** Reviewers the policy requires. */
  readonly reviewers: readonly string[];
  /** Distinct valid approvals required. At least 1. */
  readonly required: number;
  /** Roles an approver must hold; empty accepts any identity the other rules allow. */
  readonly roles: readonly string[];
  /** True when the queue output also writes HTML. Default false. */
  readonly html: boolean;
}

/** One path rule: an owner and reviewers for a source path and everything below it. */
export interface EditorialPolicyRule {
  /** Root-relative source path, using `/`, with no leading or trailing slash. */
  readonly path: string;
  /** The owner for the matched scope. */
  readonly owner?: string;
  /** Reviewers for the matched scope. */
  readonly reviewers?: readonly string[];
  /** Distinct approvals required for the matched scope. */
  readonly required?: number;
  /** Roles an approver must hold for the matched scope. */
  readonly roles?: readonly string[];
}

/** Why a policy value could not be used. */
export interface EditorialPolicyDiagnostic {
  /** A stable identifier. */
  readonly code: string;
  /** The sentence a maintainer reads. */
  readonly message: string;
  /** The 1-based position of the offending rule in `rules`, when the finding is about one rule. */
  readonly rule?: number;
}

/** The usable policy: a default plus the valid rules in their declared order. */
export interface EditorialPolicyResolution {
  /** The policy for a page no rule matches. */
  readonly default: EditorialReviewPolicy;
  /** The valid rules, in declaration order. */
  readonly rules: readonly EditorialPolicyRule[];
  /** What the parser could not use. */
  readonly diagnostics: readonly EditorialPolicyDiagnostic[];
}

/** The policy that applies to one page, with the rule path that selected it (`null` for the default). */
export interface MatchedEditorialPolicy extends EditorialReviewPolicy {
  /** The matched rule path, or `null` when the default policy applies. */
  readonly path: string | null;
}

/** How one comment stands against the page's current blocks. */
export type EditorialCommentState = "open" | "stale" | "resolved";

/** One comment's public status: its id, its block, and whether the block moved on. The text stays private. */
export interface EditorialCommentStatus {
  /** The comment's id. */
  readonly id: string;
  /** The block the comment names. */
  readonly block: string;
  /** `resolved` only after a person resolved it; `stale` when its block changed or disappeared. */
  readonly state: EditorialCommentState;
}

/** The editorial facts a published page exposes; comment text and authors are not among them. */
export interface PageEditorial {
  /** The state the page holds in this build. */
  readonly state: EditorialState;
  /** The page's owner. */
  readonly owner?: string;
  /** The reviewers the workflow requires. */
  readonly reviewers: readonly string[];
  /** Distinct valid approvals. */
  readonly approvals: number;
  /** Distinct valid approvals required. */
  readonly required: number;
  /** Comment statuses, without text or author. */
  readonly comments: readonly EditorialCommentStatus[];
  /** The publish date. */
  readonly schedule?: string;
  /** The expiry date. */
  readonly expires?: string;
  /** Where an expired page sends readers. */
  readonly destination?: string;
  /** True when the lock or front matter requested a preview. It never authorizes publication. */
  readonly preview: boolean;
  /** SHA-256 of the page's Markdown body, so an approval can be bound to this content. */
  readonly snapshot: string;
}

/** Why a page did not publish in this build. */
export type EditorialWithheldReason = "state" | "approval" | "scheduled" | "expired";

/** One page the workflow kept out of this build, with enough to write a redirect or explain the omission. */
export interface EditorialWithheld {
  /** The page's source path. */
  readonly source: string;
  /** The URL it would have published at. */
  readonly url: string;
  /** The state it holds. */
  readonly state: EditorialState;
  /** Why it did not publish. */
  readonly reason: EditorialWithheldReason;
  /** The owner, when one resolved. */
  readonly owner?: string;
  /** The publish date, when one is set. */
  readonly schedule?: string;
  /** The expiry date, when one is set. */
  readonly expires?: string;
  /** Where an expired page sends readers. */
  readonly destination?: string;
  /** Distinct valid approvals. */
  readonly approvals: number;
  /** Distinct valid approvals required. */
  readonly required: number;
}

/** Comment counts the queue reports without disclosing the comments. */
export interface EditorialCommentCounts {
  /** Comments neither resolved nor stale. */
  readonly open: number;
  /** Comments whose block changed or disappeared; still unresolved. */
  readonly stale: number;
  /** Comments a person resolved. */
  readonly resolved: number;
}

/** One page in the editorial queue, whether it published or not. */
export interface EditorialQueueEntry {
  /** The page's source path. */
  readonly source: string;
  /** The URL the page would publish at. */
  readonly url: string;
  /** The page title. */
  readonly title: string;
  /** The state it holds. */
  readonly state: EditorialState;
  /** True when this build published it. */
  readonly published: boolean;
  /** Why it did not publish; absent when it did. */
  readonly reason?: EditorialWithheldReason;
  /** The owner, when one resolved. */
  readonly owner?: string;
  /** The reviewers the workflow requires. */
  readonly reviewers: readonly string[];
  /** Distinct valid approvals. */
  readonly approvals: number;
  /** Distinct valid approvals required. */
  readonly required: number;
  /** Comment counts, without text or author. */
  readonly comments: EditorialCommentCounts;
  /** The publish date. */
  readonly schedule?: string;
  /** The expiry date. */
  readonly expires?: string;
}

/** The workflow's totals for one build. */
export interface EditorialCounts {
  /** Pages in each state, including expired pages. */
  readonly byState: Readonly<Record<EditorialState, number>>;
  /** Pages past their expiry date. */
  readonly expired: number;
  /** Pages the workflow kept out of this build. */
  readonly withheld: number;
  /** Pages under the workflow. */
  readonly total: number;
}

/** What the build tells its outputs about the editorial workflow. */
export interface SiteEditorial {
  /** The as-of date the build used, `YYYY-MM-DD`; absent when none was given. */
  readonly asOf?: string;
  /** True for an authorized preview build, the only build that publishes unpublished content. */
  readonly preview: boolean;
  /** The queue's totals. */
  readonly counts: EditorialCounts;
  /** Every page under the workflow, sorted by source path. */
  readonly queue: readonly EditorialQueueEntry[];
  /** The pages this build did not publish, sorted by source path. */
  readonly withheld: readonly EditorialWithheld[];
  /** True when the queue output also writes HTML. */
  readonly html: boolean;
}
