/**
 * The editorial state machine: which state a page may move to, who may approve it, and how a review comment follows the
 * block it names.
 *
 * Everything here is pure. A transition carries its own time input, actor, roles, reason, and content snapshot, so
 * replaying the same inputs produces the same state and the same history. The engine never reads a clock, and a page
 * never approves itself: an approval by the page's owner, author, an identity outside the required reviewers, or an
 * identity without a required role is refused and leaves the state intact.
 *
 * An approval covers one snapshot of the page's Markdown body. An approval that names no snapshot, or another
 * snapshot, does not count, so reviewed content cannot silently change underneath an approval.
 *
 * A review comment names a block and the block's fingerprint at the time. A changed or removed block makes the comment
 * `stale`; only an explicit `resolveComment` marks it resolved, so content edits never silently close a review.
 */
import { createHash } from "node:crypto";
import type {
  Block,
  Diagnostic,
  EditorialApproval,
  EditorialComment,
  EditorialCommentStatus,
  EditorialEntry,
  EditorialState,
  EditorialTransitionRecord,
  SourcePos,
} from "../contracts/index.ts";

/** Every editorial state, in the order the workflow moves through them. */
export const EDITORIAL_STATES: readonly EditorialState[] = ["draft", "in-review", "changes-requested", "approved", "scheduled"];

/** The states a page may move to from each state; every other move is refused. */
export const EDITORIAL_TRANSITIONS: Readonly<Record<EditorialState, readonly EditorialState[]>> = {
  draft: ["in-review"],
  "in-review": ["changes-requested", "approved"],
  "changes-requested": ["in-review"],
  approved: ["scheduled", "in-review"],
  scheduled: ["approved"],
};

/** The position a finding about the lock file gets when the caller names none. */
export const EDITORIAL_LOCK_FILE = "editorial.lock.json";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const COMMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BLOCK_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** True when `value` is one of the five states. */
export function isEditorialState(value: unknown): value is EditorialState {
  return typeof value === "string" && (EDITORIAL_STATES as readonly string[]).includes(value);
}

/** True for a real calendar day written `YYYY-MM-DD`; a string comparison of two of these is a date comparison. */
export function validEditorialDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** SHA-256 of a page's Markdown body: the content an approval is bound to. */
export function editorialSnapshot(markdown: string): string {
  return createHash("sha256").update(markdown).digest("hex");
}

/** The file position a finding gets when the caller names none. */
export function editorialLockPos(file = EDITORIAL_LOCK_FILE): SourcePos {
  return { file, line: 1, column: 1, endLine: 1, endColumn: 1 };
}

/** One state change a caller asks for. */
export interface EditorialTransitionInput {
  /** The state to move to. */
  readonly to: EditorialState;
  /** The identity moving the page. */
  readonly actor: string;
  /** The roles the identity holds, when the input names any. */
  readonly roles?: readonly string[];
  /** The time input, `YYYY-MM-DD`. */
  readonly at: string;
  /** Why the page moves. */
  readonly reason?: string;
  /** SHA-256 of the page's Markdown body at the transition. */
  readonly snapshot?: string;
  /** The publish date when moving to `scheduled`. */
  readonly schedule?: string;
}

/** What an approval needs to count: the page's owner, author, required reviewers, roles, and count. */
export interface EditorialApprovalContext {
  /** The page's owner. */
  readonly owner?: string;
  /** The page's author, from front matter. */
  readonly author?: string;
  /** Identities an approval must come from; empty accepts any other authorized identity. */
  readonly reviewers: readonly string[];
  /** Distinct valid approvals required. */
  readonly required: number;
  /** Roles an approver must hold; empty accepts any role. */
  readonly roles: readonly string[];
  /** The page's current content snapshot, when the caller knows it; an approval must cover it. */
  readonly snapshot?: string;
}

/** One approval's standing against the page's current content. */
export interface EditorialApprovalSummary {
  /** Distinct identities whose approvals cover the current snapshot. */
  readonly count: number;
  /** The distinct identities required. */
  readonly required: number;
  /** True when an approved page's approvals meet the requirement. */
  readonly satisfied: boolean;
  /** The approvals that counted, in record order. */
  readonly approvals: readonly EditorialApproval[];
}

/** A result that always carries the entry: an invalid request leaves it exactly as it was. */
export interface EditorialResult {
  /** The entry after the request, or the unchanged entry when it was refused. */
  readonly entry: EditorialEntry;
  /** What was refused, positioned where the caller asked. */
  readonly diagnostics: readonly Diagnostic[];
}

/** A review comment a caller asks to attach. */
export interface EditorialCommentInput {
  /** The comment's id, unique on the page. */
  readonly id: string;
  /** The reviewer's identity. */
  readonly author: string;
  /** The comment text; it stays out of public artifacts. */
  readonly body: string;
  /** The id of the block the comment is about. */
  readonly block: string;
  /** Where in the source the comment points. */
  readonly span?: SourcePos;
  /** The time input, `YYYY-MM-DD`. */
  readonly at?: string;
  /** The block's fingerprint when the comment was written. */
  readonly fingerprint?: string;
}

function finding(pos: SourcePos, id: string, message: string, help?: string): Diagnostic {
  return { id, severity: "error", message, pos, ...(help === undefined ? {} : { help }) };
}

/** True for a non-empty string with no leading or trailing whitespace. */
function nameOf(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value.trim() === value;
}

/** True for a list of distinct, non-empty names. */
function rolesOf(value: readonly unknown[]): value is readonly string[] {
  return value.every((role) => nameOf(role)) && new Set(value).size === value.length;
}

/** True for a span whose lines and columns are positive integers and whose end is not before its start. */
function spanValid(span: SourcePos): boolean {
  const positive = (value: number): boolean => Number.isInteger(value) && value >= 1;
  if (!positive(span.column) || !positive(span.line) || !positive(span.endLine) || !positive(span.endColumn)) return false;
  if (span.endLine < span.line) return false;
  return span.endLine > span.line || span.endColumn >= span.column;
}

/** Why one approval does not count for this page, or `undefined` when it does. */
function approvalProblem(
  approval: EditorialApproval,
  context: EditorialApprovalContext,
  snapshot: string | undefined,
): string | undefined {
  if (!nameOf(approval.actor)) return "An approval must name the reviewer.";
  if (!validEditorialDate(approval.at)) return "An approval must name its day as `YYYY-MM-DD`.";
  if (approval.roles !== undefined && !rolesOf(approval.roles)) return "An approval's roles must be distinct names.";
  if (approval.actor === context.owner) return `The owner ${approval.actor} cannot approve their own page.`;
  if (approval.actor === context.author) return `The author ${approval.actor} cannot approve their own page.`;
  if (context.reviewers.length > 0 && !context.reviewers.includes(approval.actor)) {
    return `${approval.actor} is not one of the page's required reviewers.`;
  }
  if (context.roles.length > 0 && !(approval.roles ?? []).some((role) => context.roles.includes(role))) {
    return `${approval.actor} does not hold one of the roles the page requires: ${context.roles.join(", ")}.`;
  }
  if (snapshot !== undefined && approval.snapshot !== snapshot) {
    return `The approval from ${approval.actor} covers other content than the page holds now.`;
  }
  return undefined;
}

/** Every approval that counts for the page's current snapshot, with one identity counted once. */
export function approvalSummary(
  entry: EditorialEntry,
  context: EditorialApprovalContext,
  snapshot?: string,
): EditorialApprovalSummary {
  const seen = new Set<string>();
  const approvals: EditorialApproval[] = [];
  for (const approval of entry.approvals ?? []) {
    if (approval.decision !== "approved") continue;
    if (approvalProblem(approval, context, snapshot) !== undefined) continue;
    if (seen.has(approval.actor)) continue;
    seen.add(approval.actor);
    approvals.push(approval);
  }
  return {
    count: approvals.length,
    required: context.required,
    satisfied: approvals.length >= context.required,
    approvals,
  };
}

/**
 * Moves a page to another state, or refuses and returns it unchanged. `approval` is required when the target is
 * `approved`: a page with too few valid approvals does not move there.
 */
export function transition(
  entry: EditorialEntry,
  input: EditorialTransitionInput,
  options: { readonly pos?: SourcePos; readonly approval?: EditorialApprovalContext } = {},
): EditorialResult {
  const pos = options.pos ?? editorialLockPos();
  const diagnostics: Diagnostic[] = [];
  if (!isEditorialState(input.to)) {
    diagnostics.push(finding(pos, "editorial.state", `\`${String(input.to)}\` is not an editorial state.`));
  }
  if (!nameOf(input.actor)) diagnostics.push(finding(pos, "editorial.actor", "A transition must name the actor."));
  if (input.roles !== undefined && !rolesOf(input.roles)) {
    diagnostics.push(finding(pos, "editorial.roles", "A transition's roles must be distinct names."));
  }
  if (!validEditorialDate(input.at)) {
    diagnostics.push(finding(pos, "editorial.date", "A transition must name its day as `YYYY-MM-DD`."));
  }
  const allowed = EDITORIAL_TRANSITIONS[entry.state] ?? [];
  if (isEditorialState(input.to) && !allowed.includes(input.to)) {
    diagnostics.push(
      finding(
        pos,
        "editorial.transition",
        `The page ${entry.page} cannot move from \`${entry.state}\` to \`${input.to}\`.`,
        allowed.length === 0 ? "No state follows this one." : `From \`${entry.state}\` the page may move to ${allowed.map((state) => `\`${state}\``).join(", ")}.`,
      ),
    );
  }
  const schedule = input.schedule ?? entry.schedule;
  if (input.to === "scheduled" && schedule === undefined) {
    diagnostics.push(finding(pos, "editorial.schedule", "A scheduled page must name the day it may publish."));
  } else if (input.schedule !== undefined && !validEditorialDate(input.schedule)) {
    diagnostics.push(finding(pos, "editorial.date", "A publish day must be written `YYYY-MM-DD`."));
  }
  if (input.to === "approved" && options.approval !== undefined) {
    const summary = approvalSummary(entry, options.approval, input.snapshot);
    if (!summary.satisfied) {
      diagnostics.push(
        finding(
          pos,
          "editorial.approval-required",
          `${entry.page} has ${summary.count} valid approval${summary.count === 1 ? "" : "s"} and needs ${summary.required}.`,
        ),
      );
    }
  }
  if (diagnostics.length > 0) return { entry, diagnostics };

  const record: EditorialTransitionRecord = {
    from: entry.state,
    to: input.to,
    actor: input.actor,
    ...(input.roles === undefined ? {} : { roles: input.roles }),
    at: input.at,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    ...(input.snapshot === undefined ? {} : { snapshot: input.snapshot }),
  };
  return {
    entry: {
      ...entry,
      state: input.to,
      ...(input.schedule === undefined ? {} : { schedule: input.schedule }),
      history: [...(entry.history ?? []), record],
    },
    diagnostics: [],
  };
}

/**
 * Records one reviewer's decision. Only `in-review` accepts a decision, only an authorized identity counts, and the
 * page moves to `approved` only when the distinct valid approvals reach the required count.
 */
export function recordApproval(
  entry: EditorialEntry,
  context: EditorialApprovalContext,
  input: EditorialApproval,
  pos: SourcePos = editorialLockPos(),
): EditorialResult {
  const diagnostics: Diagnostic[] = [];
  if (entry.state !== "in-review") {
    diagnostics.push(
      finding(pos, "editorial.approval-state", `${entry.page} is ${entry.state}; an approval is recorded only in review.`),
    );
  }
  if (!nameOf(input.actor)) diagnostics.push(finding(pos, "editorial.actor", "An approval must name the reviewer."));
  if (!validEditorialDate(input.at)) {
    diagnostics.push(finding(pos, "editorial.date", "An approval must name its day as `YYYY-MM-DD`."));
  }
  if (input.snapshot === undefined || !/^[0-9a-f]{64}$/.test(input.snapshot)) {
    diagnostics.push(finding(pos, "editorial.approval-snapshot", "An approval must name the content snapshot it reviewed."));
  }
  const problem = nameOf(input.actor)
    ? approvalProblem({ ...input, at: input.at }, context, context.snapshot ?? input.snapshot)
    : undefined;
  if (problem !== undefined) diagnostics.push(finding(pos, "editorial.approval-identity", problem));
  if ((entry.approvals ?? []).some((approval) => approval.actor === input.actor && approval.decision === "approved")) {
    diagnostics.push(finding(pos, "editorial.approval-duplicate", `${input.actor} already approved ${entry.page}.`));
  }
  if (diagnostics.length > 0) return { entry, diagnostics };

  const prior = entry.approvals ?? [];
  const approvals = prior.some((approval) => approval.actor === input.actor)
    ? prior.map((approval) => (approval.actor === input.actor ? input : approval))
    : [...prior, input];
  if (input.decision === "changes-requested") {
    const moved = transition(
      { ...entry, approvals },
      { to: "changes-requested", actor: input.actor, at: input.at, ...(input.reason === undefined ? {} : { reason: input.reason }), ...(input.snapshot === undefined ? {} : { snapshot: input.snapshot }) },
      { pos },
    );
    return moved;
  }

  const summary = approvalSummary({ ...entry, approvals }, context, context.snapshot ?? input.snapshot);
  if (!summary.satisfied) return { entry: { ...entry, approvals }, diagnostics: [] };
  const moved = transition(
    { ...entry, approvals },
    { to: "approved", actor: input.actor, at: input.at, ...(input.reason === undefined ? {} : { reason: input.reason }), ...(input.snapshot === undefined ? {} : { snapshot: input.snapshot }) },
    { pos },
  );
  return moved.diagnostics.length === 0 ? moved : { entry: { ...entry, approvals }, diagnostics: moved.diagnostics };
}

/** Replays a list of transitions from one entry and stops at the first refusal, returning the last valid state. */
export function replay(
  entry: EditorialEntry,
  inputs: readonly EditorialTransitionInput[],
  options: { readonly pos?: SourcePos; readonly approval?: EditorialApprovalContext } = {},
): EditorialResult {
  const pos = options.pos ?? editorialLockPos();
  let current = entry;
  const diagnostics: Diagnostic[] = [];
  for (const input of inputs) {
    const moved = transition(current, input, { pos, ...(options.approval === undefined ? {} : { approval: options.approval }) });
    if (moved.diagnostics.length > 0) {
      diagnostics.push(...moved.diagnostics);
      break;
    }
    current = moved.entry;
  }
  return { entry: current, diagnostics };
}

/** Attaches one review comment to the page's block and source span. */
export function addComment(
  entry: EditorialEntry,
  input: EditorialCommentInput,
  pos: SourcePos = editorialLockPos(),
): EditorialResult {
  const diagnostics: Diagnostic[] = [];
  if (!COMMENT_ID.test(input.id)) {
    diagnostics.push(finding(pos, "editorial.comment-id", "A comment id is one to 64 letters, digits, dots, dashes, or underscores."));
  }
  if (!nameOf(input.author)) diagnostics.push(finding(pos, "editorial.comment-author", "A comment must name its author."));
  if (typeof input.body !== "string" || input.body.trim() === "") {
    diagnostics.push(finding(pos, "editorial.comment-body", "A comment must have a body."));
  }
  if (!BLOCK_ID.test(input.block)) {
    diagnostics.push(finding(pos, "editorial.comment-block", "A comment must name the block it is about."));
  }
  if (input.span !== undefined && !spanValid(input.span)) {
    diagnostics.push(finding(pos, "editorial.comment-span", "A comment's span must have positive lines and columns, with its end at or after its start."));
  }
  if (input.at !== undefined && !validEditorialDate(input.at)) {
    diagnostics.push(finding(pos, "editorial.date", "A comment's day must be written `YYYY-MM-DD`."));
  }
  if ((entry.comments ?? []).some((comment) => comment.id === input.id)) {
    diagnostics.push(finding(pos, "editorial.comment-duplicate", `${entry.page} already has a comment named \`${input.id}\`.`));
  }
  if (diagnostics.length > 0) return { entry, diagnostics };
  const comment: EditorialComment = {
    id: input.id,
    author: input.author,
    body: input.body,
    block: input.block,
    ...(input.span === undefined ? {} : { span: input.span }),
    ...(input.at === undefined ? {} : { at: input.at }),
    ...(input.fingerprint === undefined ? {} : { fingerprint: input.fingerprint }),
  };
  return { entry: { ...entry, comments: [...(entry.comments ?? []), comment] }, diagnostics: [] };
}

/** Resolves one comment by name. A missing comment is refused; a changed block is never resolved automatically. */
export function resolveComment(
  entry: EditorialEntry,
  id: string,
  pos: SourcePos = editorialLockPos(),
): EditorialResult {
  const comments = entry.comments ?? [];
  const at = comments.findIndex((comment) => comment.id === id);
  if (at === -1) {
    return { entry, diagnostics: [finding(pos, "editorial.comment-unknown", `${entry.page} has no comment named \`${id}\`.`)] };
  }
  if (comments[at]!.resolved === true) return { entry, diagnostics: [] };
  const resolved = comments.map((comment, index) => (index === at ? { ...comment, resolved: true } : comment));
  return { entry: { ...entry, comments: resolved }, diagnostics: [] };
}

/**
 * How each comment stands against the page's current blocks. A block that disappeared or whose fingerprint changed
 * makes its comments `stale`; `resolved` only reflects an explicit resolution. Without a block list nothing is known
 * to have changed, so an unresolved comment stays `open`.
 */
export function commentStatuses(
  comments: readonly EditorialComment[],
  blocks?: readonly Pick<Block, "id" | "fingerprint">[],
): readonly EditorialCommentStatus[] {
  const byId = new Map((blocks ?? []).map((block) => [block.id, block]));
  return comments.map((comment) => {
    if (comment.resolved === true) return { id: comment.id, block: comment.block, state: "resolved" as const };
    if (blocks === undefined || blocks.length === 0) return { id: comment.id, block: comment.block, state: "open" as const };
    const block = byId.get(comment.block);
    if (block === undefined) return { id: comment.id, block: comment.block, state: "stale" as const };
    if (comment.fingerprint !== undefined && block.fingerprint !== undefined && comment.fingerprint !== block.fingerprint) {
      return { id: comment.id, block: comment.block, state: "stale" as const };
    }
    return { id: comment.id, block: comment.block, state: "open" as const };
  });
}
