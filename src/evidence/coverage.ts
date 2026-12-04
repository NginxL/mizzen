/**
 * The Claim Coverage Map (#1630, #1633): one public JSON document and HTML page over documentation claims, their
 * positioned source spans, and the versioned evidence vocabulary that settles them.
 *
 * A claim is `covered` only when at least one citation resolves to a `verified` record for the same snapshot. An
 * uncited claim, a missing evidence id, another snapshot, a stale entry, or an invalid entry all stay `unknown`, so
 * coverage is never raised by a citation that does not prove the sentence. Only claim ids named in `public` are
 * rendered; a withheld claim leaves a count behind, never its statement, span, or evidence.
 *
 * Building is synchronous and reads no file, network, clock, or environment.
 */
import type {
  ClaimCoverageCitation,
  ClaimCoverageClaim,
  ClaimCoverageClaimInput,
  ClaimCoverageCounts,
  ClaimCoverageInput,
  ClaimCoverageProblem,
  ClaimCoverageReport,
  ClaimCoverageResult,
  ClaimCoverageStatus,
} from "../contracts/claim-coverage.ts";
import type { EvidenceEntryInput, EvidenceRecord } from "../contracts/evidence.ts";
import type { SourcePos } from "../contracts/source.ts";
import { checkAsOf } from "../dates/as-of.ts";
import { canonicalJson } from "../data/lock.ts";
import { readEvidenceVocabulary } from "./vocabulary.ts";

/** The only input version this release reads. */
const VERSION = 1;

/** The keys version 1 names; anything else is refused instead of guessed. */
const INPUT_KEYS = ["version", "snapshot", "asOf", "maxAgeDays", "public", "claims", "evidence"] as const;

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
function problem(path: string, code: string, message: string, pos?: SourcePos): ClaimCoverageProblem {
  return { path, code, message, ...(pos === undefined ? {} : { pos }) };
}

/** Validates the top-level shape before any claim is read. */
function topProblems(input: ClaimCoverageInput): readonly ClaimCoverageProblem[] {
  if (!isRecord(input)) return [problem("", "claim-coverage.version", "Supply an object with version 1.")];
  const problems: ClaimCoverageProblem[] = [];
  if (input.version !== VERSION) {
    problems.push(problem("", "claim-coverage.version", "Set version to 1; this release reads no other version."));
  }
  for (const key of Object.keys(input)) {
    if (!(INPUT_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/${key}`, "claim-coverage.unknown-key", `Remove /${key}; version 1 does not name that field.`));
    }
  }
  if (typeof input.snapshot !== "string" || input.snapshot.trim() === "") {
    problems.push(problem("/snapshot", "claim-coverage.snapshot", "Supply a non-empty snapshot id."));
  }
  if (typeof input.asOf !== "string" || checkAsOf(input.asOf) !== undefined) {
    problems.push(problem("/asOf", "claim-coverage.as-of", "Supply a single day as `asOf`, written YYYY-MM-DD."));
  }
  if (!Number.isInteger(input.maxAgeDays) || input.maxAgeDays < 0) {
    problems.push(problem("/maxAgeDays", "claim-coverage.max-age", "Supply `maxAgeDays` as a non-negative whole number."));
  }
  if (!isStringList(input.public)) {
    problems.push(problem("/public", "claim-coverage.type", "Supply `public` as a list of claim ids."));
  }
  if (!Array.isArray(input.claims)) {
    problems.push(problem("/claims", "claim-coverage.type", "Supply `claims` as a list of claim objects."));
  }
  if (!Array.isArray(input.evidence)) {
    problems.push(problem("/evidence", "claim-coverage.type", "Supply `evidence` as a list of evidence entries."));
  }
  return problems;
}

/** Validates every claim's id, statement, span, and citations, and detects a repeated id. */
function claimProblems(claims: readonly ClaimCoverageClaimInput[]): readonly ClaimCoverageProblem[] {
  const problems: ClaimCoverageProblem[] = [];
  const seen = new Set<string>();
  claims.forEach((value, index) => {
    const path = `/claims/${index}`;
    if (!isRecord(value)) {
      problems.push(problem(path, "claim-coverage.claim", "Write every claim as an object with id, statement, and span."));
      return;
    }
    const span = validSpan(value.span) ? value.span : undefined;
    if (typeof value.id !== "string" || value.id.trim() === "") {
      problems.push(problem(`${path}/id`, "claim-coverage.claim", "Give the claim a non-empty id.", span));
    }
    if (typeof value.statement !== "string" || value.statement.trim() === "") {
      problems.push(problem(`${path}/statement`, "claim-coverage.claim", "Give the claim a non-empty statement.", span));
    }
    if (span === undefined) {
      problems.push(problem(`${path}/span`, "claim-coverage.span", "Write the claim span as a repository-relative position with 1-based inclusive lines and columns.", span));
    }
    if (value.citations !== undefined && (!isStringList(value.citations) || value.citations.some((id) => id.trim() === ""))) {
      problems.push(problem(`${path}/citations`, "claim-coverage.citation", "Cite evidence ids as a list of non-empty strings, or omit the field.", span));
    }
    if (typeof value.id === "string" && value.id.trim() !== "") {
      if (seen.has(value.id)) {
        problems.push(problem(`${path}/id`, "claim-coverage.duplicate-claim", `Remove the second claim with id ${value.id}.`, span));
      } else {
        seen.add(value.id);
      }
    }
  });
  return problems;
}

/** Validates the public selection against the claims that exist. */
function publicProblems(claims: readonly ClaimCoverageClaimInput[], ids: readonly string[]): readonly ClaimCoverageProblem[] {
  const problems: ClaimCoverageProblem[] = [];
  const known = new Set(claims.filter((claim) => isRecord(claim) && typeof claim.id === "string").map((claim) => claim.id));
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (!known.has(id)) {
      problems.push(problem(`/public/${index}`, "claim-coverage.unknown-public", `Name a claim id the input declares, or remove ${id} from public.`));
    } else if (seen.has(id)) {
      problems.push(problem(`/public/${index}`, "claim-coverage.duplicate-public", `Remove the repeated public claim id ${id}.`));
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
function evidenceProblems(entries: readonly EvidenceEntryInput[]): readonly ClaimCoverageProblem[] {
  const problems: ClaimCoverageProblem[] = [];
  entries.forEach((entry, index) => {
    if (!usableEntry(entry)) {
      problems.push(problem(`/evidence/${index}`, "claim-coverage.evidence", "Supply an evidence entry with an id, a source, and a snapshot."));
    }
  });
  return problems;
}

/** Every problem, in path then code order so a reversed input gives the same list. */
function ordered(problems: readonly ClaimCoverageProblem[]): readonly ClaimCoverageProblem[] {
  return [...problems].sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message));
}

/** One citation as the public map shows it, with a source only when that origin is public. */
function citationOf(record: EvidenceRecord): ClaimCoverageCitation {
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

/** The coverage counts from the public claims. */
function countsOf(claims: readonly ClaimCoverageClaim[]): ClaimCoverageCounts {
  const covered = claims.filter((claim) => claim.status === "covered").length;
  const uncited = claims.filter((claim) => claim.citations.length === 0).length;
  const total = claims.length;
  return {
    claims: total,
    covered,
    unknown: total - covered,
    uncited,
    broken: total - covered - uncited,
    percent: total === 0 ? null : Math.round((covered / total) * 10_000) / 100,
  };
}

/**
 * Builds the public map from claims, positioned spans, and the versioned evidence vocabulary. Every shape problem is
 * reported before a report exists; a fault in one citation is a state, not a refusal, so a broken link is visible
 * without hiding the claims around it.
 */
export function createClaimCoverage(input: ClaimCoverageInput): ClaimCoverageResult {
  const top = topProblems(input);
  if (top.length > 0) return { problems: ordered(top) };

  const claimIssues = claimProblems(input.claims);
  if (claimIssues.length > 0) return { problems: ordered(claimIssues) };
  const problems = ordered([...publicProblems(input.claims, input.public), ...evidenceProblems(input.evidence)]);
  if (problems.length > 0) return { problems };

  const publicIds = new Set(input.public);
  const publicClaims = input.claims.filter((claim) => publicIds.has(claim.id));
  const cited = [...new Set(publicClaims.flatMap((claim) => claim.citations ?? []))].sort(byCodePoint);
  const vocabulary = readEvidenceVocabulary({
    snapshot: input.snapshot,
    asOf: input.asOf,
    maxAgeDays: input.maxAgeDays,
    required: cited,
    entries: input.evidence,
  });
  const records = new Map(vocabulary.records.map((record) => [record.id, record]));

  const claims: ClaimCoverageClaim[] = publicClaims
    .map((claim) => {
      const citations = [...new Set(claim.citations ?? [])]
        .sort(byCodePoint)
        .map((id) => citationOf(records.get(id) as EvidenceRecord));
      const status: ClaimCoverageStatus = citations.some((citation) => citation.resolved) ? "covered" : "unknown";
      return { id: claim.id, statement: claim.statement, span: claim.span, status, citations };
    })
    .sort((a, b) => byCodePoint(a.id, b.id));

  return {
    report: {
      version: VERSION,
      format: "mizzen-claim-coverage-map",
      snapshot: input.snapshot,
      counts: countsOf(claims),
      claims,
      withheld: input.claims.length - publicClaims.length,
    },
    problems: [],
  };
}

/** The report as canonical JSON with one trailing LF; two producers give the same bytes. */
export function claimCoverageJson(report: ClaimCoverageReport): string {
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

/** The report as one deterministic HTML page, with a link to each claim's source span. */
export function claimCoverageHtml(report: ClaimCoverageReport): string {
  const counts = report.counts;
  const coverage = counts.percent === null
    ? "No public claim is declared."
    : `${counts.percent.toFixed(2)}% of ${counts.claims} public claim${counts.claims === 1 ? "" : "s"} covered by verified evidence.`;
  const lines: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Claim coverage map</title>",
    "</head>",
    "<body>",
    "<main>",
    "<h1>Claim coverage map</h1>",
    `<p class="snapshot">Snapshot <code>${escapeHtml(report.snapshot)}</code></p>`,
    `<p class="coverage">${escapeHtml(coverage)}</p>`,
    `<p class="counts">Covered ${counts.covered}, unknown ${counts.unknown}, uncited ${counts.uncited}, broken ${counts.broken}.</p>`,
  ];
  if (report.claims.length === 0) lines.push('<p class="empty">No public claim is declared.</p>');
  for (const claim of report.claims) {
    const href = `${claim.span.file}#L${claim.span.line}`;
    lines.push(`<article class="claim ${claim.status}" id="claim-${escapeHtml(claim.id)}">`);
    lines.push(`<h2><code>${escapeHtml(claim.id)}</code> <span class="status">${claim.status}</span></h2>`);
    lines.push(`<p class="statement">${escapeHtml(claim.statement)}</p>`);
    lines.push(`<p class="source"><a href="${escapeHtml(href)}"><code>${escapeHtml(spanText(claim.span))}</code></a></p>`);
    if (claim.citations.length === 0) {
      lines.push('<p class="citations empty">No evidence is cited; the claim stays unknown.</p>');
    } else {
      lines.push('<ul class="citations">');
      for (const citation of claim.citations) {
        const source = citation.source === undefined ? "" : ` <a href="${escapeHtml(citation.source)}">source</a>`;
        lines.push(`<li class="citation ${citation.state}"><code>${escapeHtml(citation.id)}</code>: ${citation.state}. ${escapeHtml(citation.reason)}${source}</li>`);
      }
      lines.push("</ul>");
    }
    lines.push("</article>");
  }
  lines.push(`<p class="withheld">${report.withheld} claim${report.withheld === 1 ? "" : "s"} withheld from public output.</p>`);
  lines.push("</main>");
  lines.push("</body>");
  lines.push("</html>");
  return `${lines.join("\n")}\n`;
}
