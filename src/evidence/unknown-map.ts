/**
 * The Unknown Evidence Map (#1634, #1639): one public JSON document and HTML page over unknowns, their positioned
 * source spans, scopes, stated reasons, and the versioned evidence vocabulary that settles them.
 *
 * An entry becomes `resolved` only when its needed evidence id is `verified` for the same snapshot. A skipped, failed,
 * stale, missing, or invalid record keeps the entry open, so an unknown is never read as proved. Only unknown ids named
 * in `public` are rendered; a withheld unknown leaves a count behind, never its source, scope, reason, or evidence.
 *
 * Building is synchronous and reads no file, network, clock, or environment.
 */
import type { EvidenceEntryInput, EvidenceRecord } from "../contracts/evidence.ts";
import type { KnowledgeScope, KnowledgeScopeKind } from "../contracts/knowledge.ts";
import type { SourcePos } from "../contracts/source.ts";
import type {
  UnknownEvidenceChange,
  UnknownEvidenceCitation,
  UnknownEvidenceComparison,
  UnknownEvidenceCounts,
  UnknownEvidenceEntry,
  UnknownEvidenceEntryInput,
  UnknownEvidenceInput,
  UnknownEvidenceProblem,
  UnknownEvidenceReason,
  UnknownEvidenceReasonCode,
  UnknownEvidenceReport,
  UnknownEvidenceResult,
  UnknownEvidenceStatus,
} from "../contracts/unknown-evidence.ts";
import { UNKNOWN_EVIDENCE_MAP_VERSION } from "../contracts/version.ts";
import { canonicalJson } from "../data/canonical.ts";
import { checkAsOf } from "../dates/as-of.ts";
import { readEvidenceVocabulary } from "./vocabulary.ts";

/** The only input version this release reads. */
const VERSION = 1;

/** The keys version 1 names; anything else is refused instead of guessed. */
const INPUT_KEYS = ["version", "snapshot", "asOf", "maxAgeDays", "public", "unknowns", "evidence"] as const;

/** The reason codes version 1 names. */
const REASON_CODES: readonly UnknownEvidenceReasonCode[] = ["unknown", "unsupported", "documentation-gap", "review-required"];

/** The scope kinds version 1 names. */
const SCOPE_KINDS: readonly KnowledgeScopeKind[] = ["surface", "behavior", "platform", "version"];

/** An object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A list of strings. */
function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/** Sorts by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A repository-relative path: no leading slash, no backslash, no empty, `.` or `..` segment. */
function relativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** A whole number of at least one. */
function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

/** A valid inclusive source span in a repository-relative file. */
function validSpan(value: unknown): value is SourcePos {
  if (!isRecord(value) || typeof value.file !== "string" || !relativePath(value.file)) return false;
  if (!positive(value.line) || !positive(value.column) || !positive(value.endLine) || !positive(value.endColumn)) return false;
  if (value.endLine < value.line) return false;
  return value.endLine > value.line || value.endColumn >= value.column;
}

/** A valid scope list with a known kind and a non-empty value. */
function validScope(value: unknown): value is KnowledgeScope[] {
  return Array.isArray(value) && value.every((scope) =>
    isRecord(scope) && typeof scope.kind === "string" && (SCOPE_KINDS as readonly string[]).includes(scope.kind)
    && typeof scope.value === "string" && scope.value.trim() !== "");
}

/** A reason with a known code and a non-empty sentence. */
function validReason(value: unknown): value is UnknownEvidenceReason {
  return isRecord(value)
    && typeof value.code === "string" && (REASON_CODES as readonly string[]).includes(value.code)
    && typeof value.message === "string" && value.message.trim() !== "";
}

/** A credential-free `https:` origin, the only evidence source a public map may print. */
function publicOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

/** One problem, with a JSON Pointer and a sentence that says what to write instead. */
function problem(path: string, code: string, message: string, pos?: SourcePos): UnknownEvidenceProblem {
  return { path, code, message, ...(pos === undefined ? {} : { pos }) };
}

/** Validates the top-level shape before any unknown is read. */
function topProblems(input: UnknownEvidenceInput): readonly UnknownEvidenceProblem[] {
  if (!isRecord(input)) return [problem("", "unknown-evidence.version", "Supply an object with version 1.")];
  const problems: UnknownEvidenceProblem[] = [];
  if (input.version !== VERSION) {
    problems.push(problem("", "unknown-evidence.version", "Set version to 1; this release reads no other version."));
  }
  for (const key of Object.keys(input)) {
    if (!(INPUT_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/${key}`, "unknown-evidence.unknown-key", `Remove /${key}; version 1 does not name that field.`));
    }
  }
  if (typeof input.snapshot !== "string" || input.snapshot.trim() === "") {
    problems.push(problem("/snapshot", "unknown-evidence.snapshot", "Supply a non-empty snapshot id."));
  }
  if (typeof input.asOf !== "string" || checkAsOf(input.asOf) !== undefined) {
    problems.push(problem("/asOf", "unknown-evidence.as-of", "Supply a single day as `asOf`, written YYYY-MM-DD."));
  }
  if (!Number.isInteger(input.maxAgeDays) || input.maxAgeDays < 0) {
    problems.push(problem("/maxAgeDays", "unknown-evidence.max-age", "Supply `maxAgeDays` as a non-negative whole number."));
  }
  if (!isStringList(input.public)) {
    problems.push(problem("/public", "unknown-evidence.type", "Supply `public` as a list of unknown ids."));
  }
  if (!Array.isArray(input.unknowns)) {
    problems.push(problem("/unknowns", "unknown-evidence.type", "Supply `unknowns` as a list of unknown objects."));
  }
  if (!Array.isArray(input.evidence)) {
    problems.push(problem("/evidence", "unknown-evidence.type", "Supply `evidence` as a list of evidence entries."));
  }
  return problems;
}

/** Validates every unknown's id, source, scope, reason, and needed evidence, and detects a repeated id. */
function unknownProblems(unknowns: readonly UnknownEvidenceEntryInput[]): readonly UnknownEvidenceProblem[] {
  const problems: UnknownEvidenceProblem[] = [];
  const seen = new Set<string>();
  unknowns.forEach((value, index) => {
    const path = `/unknowns/${index}`;
    if (!isRecord(value)) {
      problems.push(problem(path, "unknown-evidence.unknown", "Write every unknown as an object with id, source, scope, reason, and neededEvidence."));
      return;
    }
    const source = validSpan(value.source) ? value.source : undefined;
    if (typeof value.id !== "string" || value.id.trim() === "") {
      problems.push(problem(`${path}/id`, "unknown-evidence.unknown", "Give the unknown a non-empty id.", source));
    }
    if (source === undefined) {
      problems.push(problem(`${path}/source`, "unknown-evidence.source", "Write the source as a repository-relative position with 1-based inclusive lines and columns.", source));
    }
    if (!validScope(value.scope)) {
      problems.push(problem(`${path}/scope`, "unknown-evidence.scope", "Write `scope` as a list of { kind, value } limits with a known kind and non-empty value, or leave it empty.", source));
    }
    if (!validReason(value.reason)) {
      problems.push(problem(`${path}/reason`, "unknown-evidence.reason", "Write `reason` as { code, message } with a known code and a non-empty sentence.", source));
    }
    if (typeof value.neededEvidence !== "string" || value.neededEvidence.trim() === "") {
      problems.push(problem(`${path}/neededEvidence`, "unknown-evidence.needed-evidence", "Name the evidence id that would settle the unknown.", source));
    }
    if (typeof value.id === "string" && value.id.trim() !== "") {
      if (seen.has(value.id)) {
        problems.push(problem(`${path}/id`, "unknown-evidence.duplicate-unknown", `Remove the second unknown with id ${value.id}.`, source));
      } else {
        seen.add(value.id);
      }
    }
  });
  return problems;
}

/** Validates the public selection against the unknowns that exist. */
function publicProblems(unknowns: readonly UnknownEvidenceEntryInput[], ids: readonly string[]): readonly UnknownEvidenceProblem[] {
  const problems: UnknownEvidenceProblem[] = [];
  const known = new Set(unknowns.filter((unknown) => isRecord(unknown) && typeof unknown.id === "string").map((unknown) => unknown.id));
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (!known.has(id)) {
      problems.push(problem(`/public/${index}`, "unknown-evidence.unknown-public", `Name an unknown id the input declares, or remove ${id} from public.`));
    } else if (seen.has(id)) {
      problems.push(problem(`/public/${index}`, "unknown-evidence.duplicate-public", `Remove the repeated public unknown id ${id}.`));
    }
    seen.add(id);
  });
  return problems;
}

/** True for an `EvidenceEntryInput` the vocabulary can read without a crash. */
function usableEntry(value: unknown): value is EvidenceEntryInput {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.snapshot !== "string") return false;
  if (!isRecord(value.source) || typeof value.source.kind !== "string" || typeof value.source.origin !== "string") return false;
  if (value.executedAt !== undefined && typeof value.executedAt !== "string") return false;
  if (value.observation !== undefined && !isRecord(value.observation)) return false;
  return value.pos === undefined || validSpan(value.pos);
}

/** Validates every evidence entry before the vocabulary sees it. */
function evidenceProblems(entries: readonly EvidenceEntryInput[]): readonly UnknownEvidenceProblem[] {
  const problems: UnknownEvidenceProblem[] = [];
  entries.forEach((entry, index) => {
    if (!usableEntry(entry)) {
      problems.push(problem(`/evidence/${index}`, "unknown-evidence.evidence", "Supply an evidence entry with an id, a source, and a snapshot."));
    }
  });
  return problems;
}

/** Every problem, in path then code order so a reversed input gives the same list. */
function ordered(problems: readonly UnknownEvidenceProblem[]): readonly UnknownEvidenceProblem[] {
  return [...problems].sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message));
}

/** One citation as the public map shows it, with a source only when that origin is public. */
function citationOf(record: EvidenceRecord): UnknownEvidenceCitation {
  const source = record.source;
  return {
    id: record.id,
    state: record.status,
    resolved: record.status === "verified",
    reason: record.reason.message,
    ...(source !== undefined && publicOrigin(source.origin) ? { source: source.origin } : {}),
    ...(record.snapshot === undefined ? {} : { snapshot: record.snapshot.id }),
  };
}

/** Scope limits sorted by kind then value, so input order never changes the report. */
function sortedScope(scope: readonly KnowledgeScope[]): KnowledgeScope[] {
  return scope
    .map((limit) => ({ kind: limit.kind, value: limit.value }))
    .sort((a, b) => byCodePoint(a.kind, b.kind) || byCodePoint(a.value, b.value));
}

/** The counts from the public unknowns. */
function countsOf(unknowns: readonly UnknownEvidenceEntry[], withheld: number): UnknownEvidenceCounts {
  const resolved = unknowns.filter((unknown) => unknown.status === "resolved").length;
  return { unknowns: unknowns.length, open: unknowns.length - resolved, resolved, withheld };
}

/**
 * Builds the public map from unknowns and the versioned evidence vocabulary. Every shape problem is reported before a
 * report exists; an evidence fault is a state, not a refusal, so a missing or failed record is visible without hiding
 * the unknowns around it.
 */
export function createUnknownEvidenceMap(input: UnknownEvidenceInput): UnknownEvidenceResult {
  const top = topProblems(input);
  if (top.length > 0) return { problems: ordered(top) };

  const unknownIssues = unknownProblems(input.unknowns);
  if (unknownIssues.length > 0) return { problems: ordered(unknownIssues) };
  const problems = ordered([...publicProblems(input.unknowns, input.public), ...evidenceProblems(input.evidence)]);
  if (problems.length > 0) return { problems };

  const publicIds = new Set(input.public);
  const publicUnknowns = input.unknowns.filter((unknown) => publicIds.has(unknown.id));
  const required = [...new Set(publicUnknowns.map((unknown) => unknown.neededEvidence))].sort(byCodePoint);
  const vocabulary = readEvidenceVocabulary({
    snapshot: input.snapshot,
    asOf: input.asOf,
    maxAgeDays: input.maxAgeDays,
    required,
    entries: input.evidence,
  });
  const records = new Map(vocabulary.records.map((record) => [record.id, record]));

  const unknowns: UnknownEvidenceEntry[] = publicUnknowns
    .map((unknown) => {
      const evidence = citationOf(records.get(unknown.neededEvidence) as EvidenceRecord);
      const status: UnknownEvidenceStatus = evidence.resolved ? "resolved" : "open";
      return {
        id: unknown.id,
        source: unknown.source,
        scope: sortedScope(unknown.scope),
        reason: unknown.reason,
        neededEvidence: unknown.neededEvidence,
        status,
        evidence,
      };
    })
    .sort((a, b) => byCodePoint(a.id, b.id));
  const withheld = input.unknowns.length - publicUnknowns.length;

  return {
    report: {
      version: VERSION,
      format: "mizzen-unknown-evidence-map",
      snapshot: input.snapshot,
      counts: countsOf(unknowns, withheld),
      unknowns,
      withheld,
    },
    problems: [],
  };
}

/** The report as canonical JSON with one trailing LF; two producers give the same bytes. */
export function unknownEvidenceJson(report: UnknownEvidenceReport): string {
  return `${canonicalJson(report)}\n`;
}

/** Escapes text for HTML text and attribute values. */
function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

/** The readable span, `file:line:column-endLine:endColumn`. */
function spanText(span: SourcePos): string {
  return `${span.file}:${span.line}:${span.column}-${span.endLine}:${span.endColumn}`;
}

/** The one-line scope, or a sentence that says the unknown applies everywhere. */
function scopeText(scope: readonly KnowledgeScope[]): string {
  return scope.length === 0 ? "everywhere" : scope.map((limit) => `${limit.kind}:${limit.value}`).join(", ");
}

/** The report as one deterministic HTML page, with a link to each unknown's source span. */
export function unknownEvidenceHtml(report: UnknownEvidenceReport): string {
  const counts = report.counts;
  const lines: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Unknown evidence map</title>",
    "</head>",
    "<body>",
    "<main>",
    "<h1>Unknown evidence map</h1>",
    `<p class="snapshot">Snapshot <code>${escapeHtml(report.snapshot)}</code></p>`,
    `<p class="counts">Unknowns ${counts.unknowns}, open ${counts.open}, resolved ${counts.resolved}, withheld ${counts.withheld}.</p>`,
  ];
  if (report.unknowns.length === 0) lines.push('<p class="empty">No public unknown is declared.</p>');
  for (const unknown of report.unknowns) {
    const href = `${unknown.source.file}#L${unknown.source.line}`;
    lines.push(`<article class="unknown ${unknown.status}" id="unknown-${escapeHtml(unknown.id)}">`);
    lines.push(`<h2><code>${escapeHtml(unknown.id)}</code> <span class="status">${unknown.status}</span></h2>`);
    lines.push(`<p class="reason"><span class="code">${escapeHtml(unknown.reason.code)}</span> ${escapeHtml(unknown.reason.message)}</p>`);
    lines.push(`<p class="source"><a href="${escapeHtml(href)}"><code>${escapeHtml(spanText(unknown.source))}</code></a></p>`);
    lines.push(`<p class="scope">Scope: ${escapeHtml(scopeText(unknown.scope))}</p>`);
    const source = unknown.evidence.source === undefined ? "" : ` <a href="${escapeHtml(unknown.evidence.source)}">source</a>`;
    lines.push(`<p class="evidence">Needs <code>${escapeHtml(unknown.neededEvidence)}</code>: ${unknown.evidence.state}. ${escapeHtml(unknown.evidence.reason)}${source}</p>`);
    lines.push("</article>");
  }
  lines.push(`<p class="withheld">${report.withheld} unknown${report.withheld === 1 ? "" : "s"} withheld from public output.</p>`);
  lines.push("</main>");
  lines.push("</body>");
  lines.push("</html>");
  return `${lines.join("\n")}\n`;
}

/** The fields a stable entry is reconciled by; its evidence state is compared separately. */
function definitionOf(unknown: UnknownEvidenceEntry): string {
  return canonicalJson({
    source: unknown.source,
    scope: unknown.scope,
    reason: unknown.reason,
    neededEvidence: unknown.neededEvidence,
  });
}

/**
 * Reconciles two public maps: an entry is stable only while its definition and status stay equal. A stable open entry
 * that becomes resolved is `resolved`; the reverse is `reopened`; a changed definition is `changed`, so a new needed
 * evidence id never masquerades as the old unknown closing.
 */
export function reconcileUnknownEvidenceMaps(
  baseline: UnknownEvidenceReport,
  current: UnknownEvidenceReport,
): UnknownEvidenceComparison {
  const before = new Map(baseline.unknowns.map((unknown) => [unknown.id, unknown]));
  const after = new Map(current.unknowns.map((unknown) => [unknown.id, unknown]));
  const changes: UnknownEvidenceChange[] = [];
  const stable: UnknownEvidenceEntry[] = [];

  for (const [id, unknown] of after) {
    const earlier = before.get(id);
    if (earlier === undefined) {
      changes.push({ id, change: "added", to: unknown.status });
    } else if (definitionOf(earlier) !== definitionOf(unknown)) {
      changes.push({ id, change: "changed", from: earlier.status, to: unknown.status });
    } else if (earlier.status === "open" && unknown.status === "resolved") {
      changes.push({ id, change: "resolved", from: earlier.status, to: unknown.status });
    } else if (earlier.status === "resolved" && unknown.status === "open") {
      changes.push({ id, change: "reopened", from: earlier.status, to: unknown.status });
    } else {
      stable.push(unknown);
    }
  }
  for (const [id, unknown] of before) {
    if (!after.has(id)) changes.push({ id, change: "removed", from: unknown.status });
  }
  changes.sort((a, b) => byCodePoint(a.id, b.id));
  stable.sort((a, b) => byCodePoint(a.id, b.id));

  return {
    version: UNKNOWN_EVIDENCE_MAP_VERSION,
    baseline: baseline.snapshot,
    current: current.snapshot,
    changes,
    stable,
  };
}
