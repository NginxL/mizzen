/**
 * `editorial.lock.json`: every page under editorial review, keyed by the page's source path.
 *
 * The file is the workflow's only input for state, approvals, and review comments. A page's own front matter supplies
 * its schedule, expiry, destination, and preview request, never its state, an approval, or a comment, so a page cannot
 * approve itself. The reader validates the whole file and reports one positioned finding per unusable record; a valid
 * record is never joined by a guessed one.
 *
 * ```json
 * {
 *   "version": 1,
 *   "pages": [
 *     {
 *       "page": "guide/install.md",
 *       "state": "in-review",
 *       "owner": "docs",
 *       "reviewers": ["grace"],
 *       "approvals": [{ "actor": "grace", "roles": ["reviewer"], "at": "2026-01-02", "decision": "approved", "snapshot": "…" }],
 *       "comments": [{ "id": "scope", "author": "linus", "body": "Name the version.", "block": "install", "span": { "file": "guide/install.md", "line": 8, "column": 1, "endLine": 8, "endColumn": 18 } }],
 *       "schedule": "2026-02-01",
 *       "expires": "2026-03-01",
 *       "destination": "/archive/install/",
 *       "history": [{ "from": "draft", "to": "in-review", "actor": "ada", "at": "2026-01-02" }]
 *     }
 *   ]
 * }
 * ```
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  Diagnostic,
  EditorialApproval,
  EditorialComment,
  EditorialEntry,
  EditorialLock,
  EditorialTransitionRecord,
  SourcePos,
} from "../contracts/index.ts";
import { EDITORIAL_LOCK_FILE, editorialLockPos, isEditorialState, validEditorialDate } from "./state.ts";

/** What reading the lock found: the usable records and one finding for each record that could not be read. */
export interface EditorialLockResult {
  /** The lock when the file exists and its version is readable; absent when there is no lock. */
  readonly lock?: EditorialLock;
  /** The findings, positioned at the lock file. */
  readonly diagnostics: readonly Diagnostic[];
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function namesOf(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") return undefined;
    names.push(entry);
  }
  return names;
}

function spanOf(value: unknown): SourcePos | undefined | false {
  if (value === undefined) return undefined;
  const span = recordOf(value);
  if (span === undefined) return false;
  const { file, line, column, endLine, endColumn } = span;
  if (typeof file !== "string" || file === "") return false;
  const positive = (number: unknown): number is number => typeof number === "number" && Number.isInteger(number) && number >= 1;
  if (!positive(line) || !positive(column) || !positive(endLine) || !positive(endColumn)) return false;
  if (endLine < line || (endLine === line && endColumn < column)) return false;
  return { file, line, column, endLine, endColumn };
}

function approvalOf(value: unknown): EditorialApproval | undefined {
  const record = recordOf(value);
  if (record === undefined) return undefined;
  const { actor, roles, at, decision, reason, snapshot } = record;
  if (typeof actor !== "string" || actor.trim() === "" || !validEditorialDate(at)) return undefined;
  if (decision !== "approved" && decision !== "changes-requested") return undefined;
  const roleNames = roles === undefined ? undefined : namesOf(roles);
  if (roles !== undefined && roleNames === undefined) return undefined;
  if (reason !== undefined && typeof reason !== "string") return undefined;
  if (snapshot !== undefined && (typeof snapshot !== "string" || !/^[0-9a-f]{64}$/.test(snapshot))) return undefined;
  return {
    actor,
    ...(roleNames === undefined ? {} : { roles: roleNames }),
    at,
    decision,
    ...(reason === undefined ? {} : { reason }),
    ...(snapshot === undefined ? {} : { snapshot }),
  };
}

function commentOf(value: unknown): EditorialComment | undefined {
  const record = recordOf(value);
  if (record === undefined) return undefined;
  const { id, author, body, block, span, at, fingerprint, resolved } = record;
  if (typeof id !== "string" || id === "" || typeof author !== "string" || author.trim() === "") return undefined;
  if (typeof body !== "string" || body.trim() === "" || typeof block !== "string" || block === "") return undefined;
  if (at !== undefined && !validEditorialDate(at)) return undefined;
  if (fingerprint !== undefined && typeof fingerprint !== "string") return undefined;
  if (resolved !== undefined && typeof resolved !== "boolean") return undefined;
  const position = spanOf(span);
  if (position === false) return undefined;
  return {
    id,
    author,
    body,
    block,
    ...(position === undefined ? {} : { span: position }),
    ...(at === undefined ? {} : { at }),
    ...(fingerprint === undefined ? {} : { fingerprint }),
    ...(resolved === undefined ? {} : { resolved }),
  };
}

function historyOf(value: unknown): EditorialTransitionRecord | undefined {
  const record = recordOf(value);
  if (record === undefined) return undefined;
  const { from, to, actor, roles, at, reason, snapshot } = record;
  if (!isEditorialState(from) || !isEditorialState(to)) return undefined;
  if (typeof actor !== "string" || actor.trim() === "" || !validEditorialDate(at)) return undefined;
  const roleNames = roles === undefined ? undefined : namesOf(roles);
  if (roles !== undefined && roleNames === undefined) return undefined;
  if (reason !== undefined && typeof reason !== "string") return undefined;
  if (snapshot !== undefined && (typeof snapshot !== "string" || !/^[0-9a-f]{64}$/.test(snapshot))) return undefined;
  return {
    from,
    to,
    actor,
    ...(roleNames === undefined ? {} : { roles: roleNames }),
    at,
    ...(reason === undefined ? {} : { reason }),
    ...(snapshot === undefined ? {} : { snapshot }),
  };
}

/** One page record, or `undefined` when a required field is missing or malformed. */
function entryOf(value: unknown): EditorialEntry | undefined {
  const record = recordOf(value);
  if (record === undefined) return undefined;
  const { page, state, owner, reviewers, approvals, comments, schedule, expires, destination, preview, history } = record;
  if (typeof page !== "string" || page.trim() === "" || !isEditorialState(state)) return undefined;
  if (owner !== undefined && (typeof owner !== "string" || owner.trim() === "")) return undefined;
  const reviewerNames = reviewers === undefined ? undefined : namesOf(reviewers);
  if (reviewers !== undefined && reviewerNames === undefined) return undefined;
  if (schedule !== undefined && !validEditorialDate(schedule)) return undefined;
  if (expires !== undefined && !validEditorialDate(expires)) return undefined;
  if (destination !== undefined && (typeof destination !== "string" || destination.trim() === "")) return undefined;
  if (preview !== undefined && typeof preview !== "boolean") return undefined;
  if (approvals !== undefined && !Array.isArray(approvals)) return undefined;
  if (comments !== undefined && !Array.isArray(comments)) return undefined;
  if (history !== undefined && !Array.isArray(history)) return undefined;
  const seenApprovals = new Set<string>();
  const parsedApprovals: EditorialApproval[] = [];
  for (const approval of approvals ?? []) {
    const parsed = approvalOf(approval);
    if (parsed === undefined) return undefined;
    if (seenApprovals.has(parsed.actor)) return undefined;
    seenApprovals.add(parsed.actor);
    parsedApprovals.push(parsed);
  }
  const seenComments = new Set<string>();
  const parsedComments: EditorialComment[] = [];
  for (const comment of comments ?? []) {
    const parsed = commentOf(comment);
    if (parsed === undefined) return undefined;
    if (seenComments.has(parsed.id)) return undefined;
    seenComments.add(parsed.id);
    parsedComments.push(parsed);
  }
  const parsedHistory: EditorialTransitionRecord[] = [];
  for (const change of history ?? []) {
    const parsed = historyOf(change);
    if (parsed === undefined) return undefined;
    parsedHistory.push(parsed);
  }
  return {
    page,
    state,
    ...(owner === undefined ? {} : { owner }),
    ...(reviewerNames === undefined ? {} : { reviewers: reviewerNames }),
    ...(parsedApprovals.length === 0 ? {} : { approvals: parsedApprovals }),
    ...(parsedComments.length === 0 ? {} : { comments: parsedComments }),
    ...(schedule === undefined ? {} : { schedule }),
    ...(expires === undefined ? {} : { expires }),
    ...(destination === undefined ? {} : { destination }),
    ...(preview === undefined ? {} : { preview }),
    ...(parsedHistory.length === 0 ? {} : { history: parsedHistory }),
  };
}

/** Reads and validates `editorial.lock.json` at a site root. A missing file is not a diagnostic. */
export async function readEditorialLock(root: string): Promise<EditorialLockResult> {
  const pos = editorialLockPos(EDITORIAL_LOCK_FILE);
  let text: string;
  try {
    text = await readFile(join(root, EDITORIAL_LOCK_FILE), "utf8");
  } catch {
    return { diagnostics: [] };
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return {
      diagnostics: [{
        id: "editorial.lock-invalid",
        severity: "error",
        message: `${EDITORIAL_LOCK_FILE} is not valid JSON.`,
        pos,
        help: "Write one JSON object with `version` and `pages`.",
      }],
    };
  }
  const record = recordOf(value);
  if (record === undefined || record.version !== 1) {
    return {
      diagnostics: [{
        id: "editorial.lock-invalid",
        severity: "error",
        message: `${EDITORIAL_LOCK_FILE} is not version 1.`,
        pos,
        help: "Set `version` to 1.",
      }],
    };
  }
  if (!Array.isArray(record.pages)) {
    return {
      diagnostics: [{
        id: "editorial.lock-invalid",
        severity: "error",
        message: `${EDITORIAL_LOCK_FILE} has no \`pages\` list.`,
        pos,
        help: "Add a `pages` array of page records.",
      }],
    };
  }
  const diagnostics: Diagnostic[] = [];
  const pages: EditorialEntry[] = [];
  const seen = new Set<string>();
  record.pages.forEach((raw, index) => {
    const entry = entryOf(raw);
    if (entry === undefined) {
      diagnostics.push({
        id: "editorial.lock-invalid",
        severity: "error",
        message: `${EDITORIAL_LOCK_FILE} page ${index + 1} is not a valid editorial record.`,
        pos,
        help: "Name the page and one of the five states; give dates as `YYYY-MM-DD` and approvals a 64-hex snapshot.",
      });
      return;
    }
    if (seen.has(entry.page)) {
      diagnostics.push({
        id: "editorial.lock-duplicate",
        severity: "error",
        message: `${entry.page} appears twice in ${EDITORIAL_LOCK_FILE}.`,
        pos,
        help: "Keep one record for each page.",
      });
      return;
    }
    seen.add(entry.page);
    pages.push(entry);
  });
  return { lock: { version: 1, pages }, diagnostics };
}
