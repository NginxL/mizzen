/**
 * The build's editorial decision: which pages this build publishes, which it withholds, and the queue it reports.
 *
 * A page outside the lock is untouched. A locked page publishes only when its state is `approved` or `scheduled`, its
 * distinct valid approvals reach the scope's required count, and (for `scheduled`) the build's as-of date has reached
 * the page's publish date. A page at or past its expiry date leaves the build even when it was approved. An authorized
 * preview build publishes every locked page; a public build never treats a page's preview request as permission.
 *
 * The schedule, expiry, destination, and preview request come from the page's front matter first and the lock second,
 * so one page can carry its dates beside its content. The state, approvals, and comments come only from the lock.
 */
import type {
  Diagnostic,
  EditorialCounts,
  EditorialEntry,
  EditorialLock,
  EditorialPolicyResolution,
  EditorialQueueEntry,
  EditorialState,
  EditorialWithheld,
  EditorialWithheldReason,
  Page,
  SiteEditorial,
} from "../contracts/index.ts";
import { editorialScopeFor } from "./policy.ts";
import { approvalSummary, commentStatuses, editorialSnapshot, validEditorialDate } from "./state.ts";

/** What {@link applyEditorial} reads. */
export interface EditorialBuildInput {
  /** Every page the model built, before visibility or navigation filters. */
  readonly pages: readonly Page[];
  /** The editorial lock; absent builds every page as it did before the workflow existed. */
  readonly lock?: EditorialLock;
  /** The resolved owner and reviewer policy. */
  readonly policy: EditorialPolicyResolution;
  /** The as-of date, `YYYY-MM-DD`; the only clock the decision reads. */
  readonly asOf?: string;
  /** True for an authorized preview build, the only build that publishes unpublished content. */
  readonly preview: boolean;
}

/** What {@link applyEditorial} decided. */
export interface EditorialBuildResult {
  /** The pages this build publishes, each with `editorial` set when the workflow tracks it. */
  readonly pages: readonly Page[];
  /** The queue, counts, and withheld pages; absent when no page is under review. */
  readonly site?: SiteEditorial;
  /** What the lock, front matter, or missing as-of could not support. */
  readonly diagnostics: readonly Diagnostic[];
}

interface FrontMatterFacts {
  readonly schedule?: string;
  readonly expires?: string;
  readonly destination?: string;
  readonly preview: boolean;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Reads the page's own editorial dates and preview request, reporting a value it cannot use. */
function frontMatterFacts(page: Page, diagnostics: Diagnostic[]): FrontMatterFacts {
  const raw: unknown = page.frontMatter.editorial;
  if (raw === undefined) return { preview: false };
  const record = recordOf(raw);
  if (record === undefined) {
    diagnostics.push({
      id: "editorial.frontmatter",
      severity: "error",
      message: `The page ${page.source.file} has an editorial value that is not a mapping.`,
      pos: page.source,
      help: "Write `editorial: { schedule, expires, destination, preview }`.",
    });
    return { preview: false };
  }
  const facts: { schedule?: string; expires?: string; destination?: string; preview: boolean } = { preview: false };
  for (const field of ["schedule", "expires"] as const) {
    const value = record[field];
    if (value === undefined) continue;
    if (validEditorialDate(value)) facts[field] = value;
    else {
      diagnostics.push({
        id: "editorial.date",
        severity: "error",
        message: `The page ${page.source.file} has an invalid editorial \`${field}\` date.`,
        pos: page.source,
        help: "Write the day as `YYYY-MM-DD`.",
      });
    }
  }
  if (record.destination !== undefined) {
    if (typeof record.destination === "string" && record.destination.trim() !== "") facts.destination = record.destination;
    else {
      diagnostics.push({
        id: "editorial.destination",
        severity: "error",
        message: `The page ${page.source.file} has an invalid editorial \`destination\`.`,
        pos: page.source,
        help: "Write a site path starting with `/` or an `https` URL.",
      });
    }
  }
  if (record.preview !== undefined) {
    if (typeof record.preview === "boolean") facts.preview = record.preview;
    else {
      diagnostics.push({
        id: "editorial.preview",
        severity: "error",
        message: `The page ${page.source.file} has an invalid editorial \`preview\` value.`,
        pos: page.source,
        help: "Write `preview: true` or `preview: false`.",
      });
    }
  }
  return {
    ...(facts.schedule === undefined ? {} : { schedule: facts.schedule }),
    ...(facts.expires === undefined ? {} : { expires: facts.expires }),
    ...(facts.destination === undefined ? {} : { destination: facts.destination }),
    preview: facts.preview,
  };
}

/** The author a page declares in front matter, so the page's own author cannot approve it. */
function authorOf(page: Page): string | undefined {
  const author = page.frontMatter.author;
  return typeof author === "string" && author.trim() !== "" ? author : undefined;
}

/** Why a locked page does not publish in this build, or `undefined` when it does. */
function withheldReason(
  state: EditorialState,
  facts: { readonly schedule?: string; readonly expires?: string },
  satisfied: boolean,
  asOf: string | undefined,
): EditorialWithheldReason | undefined {
  if (facts.expires !== undefined && asOf !== undefined && asOf >= facts.expires) return "expired";
  if (state !== "approved" && state !== "scheduled") return "state";
  if (!satisfied) return "approval";
  if (state === "scheduled") {
    if (facts.schedule === undefined || asOf === undefined || asOf < facts.schedule) return "scheduled";
  }
  return undefined;
}

/** Applies the editorial workflow to a build's pages. */
export function applyEditorial(input: EditorialBuildInput): EditorialBuildResult {
  const diagnostics: Diagnostic[] = [];
  const asOf = input.asOf !== undefined && validEditorialDate(input.asOf) ? input.asOf : undefined;
  if (input.asOf !== undefined && asOf === undefined) {
    diagnostics.push({
      id: "editorial.as-of",
      severity: "error",
      message: `The build's as-of date \`${input.asOf}\` is not a day.`,
      help: "Write the as-of date as `YYYY-MM-DD`.",
    });
  }
  const entries = input.lock?.pages ?? [];
  if (entries.length === 0) return { pages: input.pages, diagnostics };

  const byPage = new Map(entries.map((entry) => [entry.page, entry]));
  const seen = new Set<string>();
  const counts: Record<EditorialState, number> = {
    draft: 0,
    "in-review": 0,
    "changes-requested": 0,
    approved: 0,
    scheduled: 0,
  };
  const queue: EditorialQueueEntry[] = [];
  const withheld: EditorialWithheld[] = [];
  const published: Page[] = [];
  let expired = 0;
  let missingAsOf = false;

  for (const page of input.pages) {
    const entry: EditorialEntry | undefined = byPage.get(page.source.file);
    if (entry === undefined) {
      published.push(page);
      continue;
    }
    seen.add(entry.page);
    counts[entry.state] += 1;
    const facts = frontMatterFacts(page, diagnostics);
    const schedule = facts.schedule ?? entry.schedule;
    const expires = facts.expires ?? entry.expires;
    const destination = facts.destination ?? entry.destination;
    const preview = facts.preview || entry.preview === true;
    if ((schedule !== undefined || expires !== undefined) && asOf === undefined && !missingAsOf) {
      missingAsOf = true;
      diagnostics.push({
        id: "editorial.as-of",
        severity: "warning",
        message: "The editorial workflow has publish or expiry dates, but the build has no as-of date.",
        help: "Pass `--as-of YYYY-MM-DD` (or set `asOf` in the config) so a scheduled or expired page is decided by an explicit day.",
      });
    }

    const snapshot = editorialSnapshot(page.markdown);
    const scope = editorialScopeFor(input.policy, page.source.file, entry);
    const author = authorOf(page);
    const context = {
      ...scope,
      ...(author === undefined ? {} : { author }),
      snapshot,
    };
    const summary = approvalSummary(entry, context, snapshot);
    const statuses = commentStatuses(entry.comments ?? [], page.blocks);
    const reason = input.preview
      ? undefined
      : withheldReason(entry.state, { ...(schedule === undefined ? {} : { schedule }), ...(expires === undefined ? {} : { expires }) }, summary.satisfied, asOf);
    const pageEditorial = {
      state: entry.state,
      ...(scope.owner === undefined ? {} : { owner: scope.owner }),
      reviewers: scope.reviewers,
      approvals: summary.count,
      required: scope.required,
      comments: statuses,
      ...(schedule === undefined ? {} : { schedule }),
      ...(expires === undefined ? {} : { expires }),
      ...(destination === undefined ? {} : { destination }),
      preview,
      snapshot,
    };

    queue.push({
      source: page.source.file,
      url: page.url,
      title: page.title,
      state: entry.state,
      published: reason === undefined,
      ...(reason === undefined ? {} : { reason }),
      ...(scope.owner === undefined ? {} : { owner: scope.owner }),
      reviewers: scope.reviewers,
      approvals: summary.count,
      required: scope.required,
      comments: {
        open: statuses.filter((status) => status.state === "open").length,
        stale: statuses.filter((status) => status.state === "stale").length,
        resolved: statuses.filter((status) => status.state === "resolved").length,
      },
      ...(schedule === undefined ? {} : { schedule }),
      ...(expires === undefined ? {} : { expires }),
    });

    if (reason === undefined) {
      published.push({ ...page, editorial: pageEditorial });
      continue;
    }
    if (reason === "expired") expired += 1;
    withheld.push({
      source: page.source.file,
      url: page.url,
      state: entry.state,
      reason,
      ...(scope.owner === undefined ? {} : { owner: scope.owner }),
      ...(schedule === undefined ? {} : { schedule }),
      ...(expires === undefined ? {} : { expires }),
      ...(destination === undefined ? {} : { destination }),
      approvals: summary.count,
      required: scope.required,
    });
  }

  for (const entry of entries) {
    if (seen.has(entry.page)) continue;
    diagnostics.push({
      id: "editorial.unknown-page",
      severity: "warning",
      message: `The editorial lock names ${entry.page}, which this build does not contain.`,
      help: "Fix the source path, or remove the record from `editorial.lock.json`.",
    });
  }

  const byCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  queue.sort((a, b) => byCodePoint(a.source, b.source));
  withheld.sort((a, b) => byCodePoint(a.source, b.source));
  const countsOut: EditorialCounts = { byState: counts, expired, withheld: withheld.length, total: entries.length };
  return {
    pages: published,
    site: {
      ...(asOf === undefined ? {} : { asOf }),
      preview: input.preview,
      counts: countsOut,
      queue,
      withheld,
      html: input.policy.default.html,
    },
    diagnostics,
  };
}
