/**
 * The Verification Timeline (#1669): one HTML page and one JSONL document that project a parsed trace into the task,
 * change, check, approval, and publish-proposal events a reader replays.
 *
 * Every entry is a recorded trace event. An event outside the named phases is still published as `event`, and a failed,
 * refused, or skipped event keeps its status. A visible result with no trace receipt, and an approval whose status is
 * not `ok`, become explicit gaps instead of quietly shortening the timeline.
 *
 * A reference the reader's audience may not see is dropped from an entry and counted in `withheld`; the entry itself
 * always survives. Building, rendering, and writing read no file, network, clock, or environment.
 */
import type {
  VerificationTimeline,
  VerificationTimelineAccess,
  VerificationTimelineEntry,
  VerificationTimelineEntryKind,
  VerificationTimelineGap,
  VerificationTimelineInput,
  VerificationTimelineProblem,
  VerificationTimelineResult,
  VerificationTimelineVersion,
} from "../contracts/verification-timeline.ts";
import type { TraceDocument, TraceEvent, TraceLinks, TraceReceipt } from "../contracts/trace.ts";
import type { VisibilityValue } from "../contracts/permissions.ts";
import { VERIFICATION_TIMELINE_VERSION } from "../contracts/version.ts";
import { canonicalJson } from "../data/canonical.ts";
import { normalizeVisibility, visibleTo } from "../permissions/visibility.ts";
import { parseTrace } from "./parse.ts";
import { referenceProblem } from "./safe.ts";

/** The only timeline version this release writes. */
const VERSION: VerificationTimelineVersion = VERIFICATION_TIMELINE_VERSION;

/** The format marker every timeline carries. */
const FORMAT = "mizzen-verification-timeline" as const;

/** The fields version 1 names, and nothing else. */
const INPUT_KEYS = ["version", "trace", "access", "audience"] as const;
const ACCESS_KEYS = ["reference", "visibility"] as const;

/** The link fields that name a reference. */
const LINK_KEYS = ["pack", "patch", "transaction", "diff"] as const;

/** An object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-empty string, unchanged. */
function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** A list of non-empty strings. */
function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isText);
}

/** Sorts by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One problem, with a JSON Pointer and a sentence that says what to write instead. */
function problem(path: string, code: string, message: string): VerificationTimelineProblem {
  return { path, code, message };
}

/** Every problem in path, code, then message order, so a reversed input gives the same list. */
function ordered(problems: readonly VerificationTimelineProblem[]): readonly VerificationTimelineProblem[] {
  return [...problems].sort(
    (a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message),
  );
}

/** Refuses every key outside `allowed`, so a hidden prompt or conversation field cannot be carried. */
function closed(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  problems: VerificationTimelineProblem[],
  what: string,
): void {
  for (const key of Object.keys(record)) {
    if (allowed.includes(key)) continue;
    problems.push(
      problem(
        `${path}/${key}`,
        "verification-timeline.unknown-key",
        `Remove the ${what} field \`${key}\`; the public timeline holds no prompt, model, or conversation data.`,
      ),
    );
  }
}

/** The reader's audiences, sorted and deduplicated. */
function audienceOf(value: unknown, problems: VerificationTimelineProblem[]): readonly string[] {
  if (value === undefined) return [];
  if (!isTextList(value)) {
    problems.push(
      problem(
        "/audience",
        "verification-timeline.audience",
        "Supply `audience` as a list of non-empty names, or omit it.",
      ),
    );
    return [];
  }
  return [...new Set(value)].sort(byCodePoint);
}

/** The visibility rules, keyed by reference; an absent rule is public and a repeated one is refused. */
function accessOf(value: unknown, problems: VerificationTimelineProblem[]): ReadonlyMap<string, VisibilityValue> {
  const rules = new Map<string, VisibilityValue>();
  if (value === undefined) return rules;
  if (!Array.isArray(value)) {
    problems.push(
      problem("/access", "verification-timeline.access", "Supply `access` as a list of reference rules, or omit it."),
    );
    return rules;
  }
  value.forEach((entry, index) => {
    const path = `/access/${index}`;
    if (!isRecord(entry)) {
      problems.push(
        problem(path, "verification-timeline.access", "An access rule must be an object with a reference and a visibility."),
      );
      return;
    }
    closed(entry, ACCESS_KEYS, path, problems, "access");
    if (!isText(entry.reference)) {
      problems.push(
        problem(`${path}/reference`, "verification-timeline.access", "An access rule needs a non-empty reference."),
      );
      return;
    }
    const unsafe = referenceProblem(entry.reference);
    if (unsafe !== undefined) {
      problems.push(problem(`${path}/reference`, "verification-timeline.access", `The reference ${unsafe}.`));
      return;
    }
    const normalized = normalizeVisibility(entry.visibility);
    if (normalized.problem !== undefined) {
      problems.push(problem(`${path}/visibility`, "verification-timeline.visibility", normalized.problem));
      return;
    }
    if (normalized.visibility === undefined) {
      problems.push(
        problem(
          `${path}/visibility`,
          "verification-timeline.visibility",
          "Supply `visibility` as `public`, `private`, or a list of audiences.",
        ),
      );
      return;
    }
    if (rules.has(entry.reference)) {
      problems.push(
        problem(
          `${path}/reference`,
          "verification-timeline.duplicate-access",
          `The reference "${entry.reference}" is listed twice; keep one rule.`,
        ),
      );
      return;
    }
    rules.set(entry.reference, normalized.visibility);
  });
  return rules;
}

/** What one recorded event contributes to the timeline. */
function kindOf(event: TraceEvent): VerificationTimelineEntryKind {
  if (event.kind === "edit") return "change";
  if (event.kind === "verify") return "check";
  if (event.kind === "approval") return "approval";
  if (event.kind === "tool" && event.capability.startsWith("publish")) return "publish";
  return "event";
}

/** The link fields this reader may see; `withheld` counts every drop. */
function filteredLinks(links: TraceLinks, visible: (reference: string) => boolean): { links?: TraceLinks; withheld: number } {
  const next: { -readonly [K in keyof TraceLinks]: TraceLinks[K] } = { ...links };
  let withheld = 0;
  for (const key of LINK_KEYS) {
    const reference = next[key];
    if (reference === undefined || visible(reference)) continue;
    delete next[key];
    withheld += 1;
  }
  return { withheld, ...(Object.keys(next).length === 0 ? {} : { links: next }) };
}

/** The receipt that backs one reference, or `undefined`. */
function receiptOf(receipts: readonly TraceReceipt[], reference: string): TraceReceipt | undefined {
  return receipts.find((receipt) => receipt.reference === reference);
}

/** One entry, its explicit gap, and how many references this reader could not see. */
function entryOf(
  event: TraceEvent,
  receipts: readonly TraceReceipt[],
  visible: (reference: string) => boolean,
): { entry: VerificationTimelineEntry; withheld: number } {
  let withheld = 0;
  const kind = kindOf(event);
  const result = event.result !== null && visible(event.result) ? event.result : undefined;
  if (event.result !== null && result === undefined) withheld += 1;
  const file = event.file !== undefined && visible(event.file) ? event.file : undefined;
  if (event.file !== undefined && file === undefined) withheld += 1;
  const linked = event.links === undefined ? { withheld: 0 } : filteredLinks(event.links, visible);
  withheld += linked.withheld;

  const receipt = result === undefined ? undefined : receiptOf(receipts, result);
  let gap: VerificationTimelineGap | undefined;
  if (kind === "approval" && event.status !== "ok") {
    gap = {
      sequence: event.sequence,
      kind,
      code: "verification-timeline.invalid-approval",
      message: `The approval at sequence ${event.sequence} ended "${event.status}"; a valid approval has status "ok".`,
    };
  } else if (result !== undefined && receipt === undefined) {
    gap = {
      sequence: event.sequence,
      kind,
      code: "verification-timeline.missing-receipt",
      message: `The result "${result}" has no trace receipt; record the receipt that backs it instead of publishing an unbacked result.`,
    };
  }

  const entry: VerificationTimelineEntry = {
    sequence: event.sequence,
    kind,
    capability: event.capability,
    status: event.status,
    ...(file === undefined ? {} : { file }),
    ...(result === undefined ? {} : { result }),
    ...(receipt === undefined ? {} : { receipt: receipt.id }),
    ...(linked.links === undefined ? {} : { links: linked.links }),
    ...(event.reason === undefined ? {} : { reason: event.reason }),
    ...(event.policy === undefined ? {} : { policy: event.policy }),
    ...(gap === undefined ? {} : { gap }),
  };
  return { entry, withheld };
}

/**
 * Builds the timeline. Shape problems stop the build; a missing receipt or invalid approval is a gap in the timeline,
 * not a refusal, so the rest of the run stays reviewable.
 */
export function buildVerificationTimeline(input: VerificationTimelineInput): VerificationTimelineResult {
  if (!isRecord(input)) {
    return { problems: [problem("", "verification-timeline.version", "Supply an object with version 1.")] };
  }
  const problems: VerificationTimelineProblem[] = [];
  if (input.version !== VERSION) {
    problems.push(problem("/version", "verification-timeline.version", "Set version to 1; this release reads no other version."));
  }
  for (const key of Object.keys(input)) {
    if ((INPUT_KEYS as readonly string[]).includes(key)) continue;
    problems.push(
      problem(`/${key}`, "verification-timeline.unknown-key", `Remove /${key}; version 1 does not name that field.`),
    );
  }
  const audience = audienceOf(input.audience, problems);
  const rules = accessOf(input.access, problems);

  const parsed = parseTrace(input.trace);
  if (parsed.trace === undefined) {
    for (const entry of parsed.problems) {
      problems.push(problem(`/trace${entry.path}`, "verification-timeline.trace", `${entry.code}: ${entry.message}`));
    }
  }
  if (problems.length > 0 || parsed.trace === undefined) return { problems: ordered(problems) };
  const trace: TraceDocument = parsed.trace;

  const visible = (reference: string): boolean => visibleTo(rules.get(reference), audience);
  let withheld = 0;
  const entries: VerificationTimelineEntry[] = [];
  const gaps: VerificationTimelineGap[] = [];
  for (const event of trace.events) {
    const built = entryOf(event, trace.receipts, visible);
    withheld += built.withheld;
    entries.push(built.entry);
    if (built.entry.gap !== undefined) gaps.push(built.entry.gap);
  }

  return {
    timeline: {
      version: VERSION,
      format: FORMAT,
      task: { id: trace.task.id, goal: trace.task.goal },
      snapshot: trace.snapshot.id,
      sourceTrace: trace.id,
      audience,
      entries,
      gaps,
      complete: gaps.length === 0,
      withheld,
    },
    problems: [],
  };
}

/** One timeline record: a header, then one line per entry, in canonical JSON. */
export function verificationTimelineJsonl(timeline: VerificationTimeline): string {
  const header = {
    kind: "timeline",
    version: timeline.version,
    format: timeline.format,
    task: timeline.task,
    snapshot: timeline.snapshot,
    sourceTrace: timeline.sourceTrace,
    audience: timeline.audience,
    complete: timeline.complete,
    withheld: timeline.withheld,
    gaps: timeline.gaps,
  };
  return `${[header, ...timeline.entries].map(canonicalJson).join("\n")}\n`;
}

/** Escapes text for HTML text and attribute values. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}

/** The span of a link as one stable line. */
function spanText(span: NonNullable<TraceLinks["span"]>): string {
  return `L${span.line}:${span.column}-${span.endLine}:${span.endColumn}`;
}

/** One entry's links, in the trace's fixed key order. */
function linksHtml(links: TraceLinks): string[] {
  const parts: string[] = [];
  for (const key of ["pack", "patch", "span", "transaction", "diff"] as const) {
    const value = links[key];
    if (value === undefined) continue;
    parts.push(`<span class="link ${key}"><code>${escapeHtml(key)}</code> ${escapeHtml(typeof value === "string" ? value : spanText(value))}</span>`);
  }
  return parts.length === 0 ? [] : [`<p class="links">${parts.join(" ")}</p>`];
}

/** One entry's article. */
function entryHtml(entry: VerificationTimelineEntry): string[] {
  const lines: string[] = [
    `<li class="entry ${entry.kind} ${entry.status}" id="event-${entry.sequence}">`,
    `<p class="meta"><span class="kind">${escapeHtml(entry.kind)}</span> <code>${escapeHtml(entry.capability)}</code> <span class="status">${escapeHtml(entry.status)}</span></p>`,
  ];
  if (entry.file !== undefined) lines.push(`<p class="file"><code>${escapeHtml(entry.file)}</code></p>`);
  if (entry.result !== undefined) {
    const receipt = entry.receipt === undefined ? "" : ` receipt <code>${escapeHtml(entry.receipt)}</code>`;
    lines.push(`<p class="result">result <code>${escapeHtml(entry.result)}</code>${receipt}</p>`);
  }
  if (entry.links !== undefined) lines.push(...linksHtml(entry.links));
  if (entry.reason !== undefined) lines.push(`<p class="reason">${escapeHtml(entry.reason)}</p>`);
  if (entry.policy !== undefined) lines.push(`<p class="policy"><code>${escapeHtml(entry.policy)}</code></p>`);
  if (entry.gap !== undefined) {
    lines.push(`<p class="gap" data-code="${escapeHtml(entry.gap.code)}">${escapeHtml(entry.gap.message)}</p>`);
  }
  lines.push("</li>");
  return lines;
}

/** The timeline as one deterministic HTML page: every entry in order, with every gap visible. */
export function verificationTimelineHtml(timeline: VerificationTimeline): string {
  const lines: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Verification timeline</title>",
    "</head>",
    "<body>",
    "<main>",
    "<h1>Verification timeline</h1>",
    `<p class="task"><code>${escapeHtml(timeline.task.id)}</code> ${escapeHtml(timeline.task.goal)}</p>`,
    `<p class="snapshot">Snapshot <code>${escapeHtml(timeline.snapshot)}</code>; source trace <code>${escapeHtml(timeline.sourceTrace)}</code>.</p>`,
    `<p class="audience">Audience: ${timeline.audience.length === 0 ? "public" : timeline.audience.map(escapeHtml).join(", ")}.</p>`,
    timeline.complete
      ? '<p class="state complete">No gaps.</p>'
      : `<p class="state incomplete">${timeline.gaps.length} gap${timeline.gaps.length === 1 ? "" : "s"}.</p>`,
    `<p class="withheld">${timeline.withheld} reference${timeline.withheld === 1 ? "" : "s"} withheld.</p>`,
    '<ol class="timeline">',
  ];
  for (const entry of timeline.entries) lines.push(...entryHtml(entry));
  lines.push("</ol>", "</main>", "</body>", "</html>");
  return `${lines.join("\n")}\n`;
}
