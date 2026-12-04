/**
 * The Source-guided Documentation Tour (#1646): one public JSON document and one HTML tour over documentation stops
 * and the exact source span each stop narrates, bound to the snapshot that span was read at.
 *
 * A stop is `current` only when its recorded snapshot is the input snapshot; every other stop is `stale` and keeps the
 * span and snapshot it was recorded with. Only stop ids named in `public` are rendered, so a withheld stop leaves a
 * count behind, never its title, page, or span.
 *
 * Building is synchronous and reads no file, network, clock, or environment.
 */
import type {
  SourceTourInput,
  SourceTourProblem,
  SourceTourReport,
  SourceTourResult,
  SourceTourStop,
  SourceTourStopInput,
  SourceTourStopKind,
} from "../contracts/source-tour.ts";
import type { SourcePos } from "../contracts/source.ts";
import { canonicalJson } from "../data/lock.ts";

/** The only input version this release reads. */
const VERSION = 1;

/** The keys version 1 names; anything else is refused instead of guessed. */
const INPUT_KEYS = ["version", "snapshot", "public", "stops"] as const;

/** The five source kinds a stop may name. */
const KINDS: readonly SourceTourStopKind[] = ["code", "data", "test", "decision", "doc"];

/** A stable stop id: letters, digits, dot, dash, and underscore, starting with a letter or digit. */
const STOP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/** An object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A list of non-empty strings. */
function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.trim() !== "");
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

/** A public page: a repository-relative path, or a credential-free `https:` URL. */
function publicPage(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() === "") return false;
  if (!value.startsWith("https://")) return relativePath(value);
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

/** One problem, with a JSON Pointer and a sentence that says what to write instead. */
function problem(path: string, code: string, message: string, pos?: SourcePos): SourceTourProblem {
  return { path, code, message, ...(pos === undefined ? {} : { pos }) };
}

/** Validates the top-level shape before any stop is read. */
function topProblems(input: SourceTourInput): readonly SourceTourProblem[] {
  if (!isRecord(input)) return [problem("", "source-tour.version", "Supply an object with version 1.")];
  const problems: SourceTourProblem[] = [];
  if (input.version !== VERSION) {
    problems.push(problem("", "source-tour.version", "Set version to 1; this release reads no other version."));
  }
  for (const key of Object.keys(input)) {
    if (!(INPUT_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/${key}`, "source-tour.unknown-key", `Remove /${key}; version 1 does not name that field.`));
    }
  }
  if (typeof input.snapshot !== "string" || input.snapshot.trim() === "") {
    problems.push(problem("/snapshot", "source-tour.snapshot", "Supply a non-empty snapshot id."));
  }
  if (!isIdList(input.public)) {
    problems.push(problem("/public", "source-tour.type", "Supply `public` as a list of stop ids."));
  }
  if (!Array.isArray(input.stops)) {
    problems.push(problem("/stops", "source-tour.type", "Supply `stops` as a list of stop objects."));
  }
  return problems;
}

/** Validates one stop's id, title, page, source, and span; returns the valid span when it has one. */
function sourceProblems(source: Record<string, unknown>, path: string): readonly SourceTourProblem[] {
  const problems: SourceTourProblem[] = [];
  const span = validSpan(source.span) ? source.span : undefined;
  if (typeof source.kind !== "string" || !(KINDS as readonly string[]).includes(source.kind)) {
    problems.push(problem(`${path}/kind`, "source-tour.kind", "Set `kind` to code, data, test, decision, or doc.", span));
  }
  if (span === undefined) {
    problems.push(problem(`${path}/span`, "source-tour.span", "Write the span as a repository-relative position with 1-based inclusive lines and columns.", span));
  }
  if (typeof source.snapshot !== "string" || source.snapshot.trim() === "") {
    problems.push(problem(`${path}/snapshot`, "source-tour.source", "Give the source the non-empty snapshot id it was read at.", span));
  }
  for (const name of ["symbol", "record", "decision"] as const) {
    const value = source[name];
    if (value !== undefined && (typeof value !== "string" || value.trim() === "")) {
      problems.push(problem(`${path}/${name}`, "source-tour.source", `Write \`${name}\` as a non-empty name, or omit the field.`, span));
    }
  }
  return problems;
}

/** Validates every stop and detects a repeated id. */
function stopProblems(stops: readonly SourceTourStopInput[]): readonly SourceTourProblem[] {
  const problems: SourceTourProblem[] = [];
  const seen = new Set<string>();
  stops.forEach((value, index) => {
    const path = `/stops/${index}`;
    if (!isRecord(value)) {
      problems.push(problem(path, "source-tour.stop", "Write every stop as an object with id, title, page, and source."));
      return;
    }
    const source = isRecord(value.source) ? value.source : undefined;
    const span = source !== undefined && validSpan(source.span) ? source.span : undefined;
    if (typeof value.id !== "string" || !STOP_ID.test(value.id)) {
      problems.push(problem(`${path}/id`, "source-tour.stop", "Give the stop an id of letters, digits, dot, dash, or underscore, starting with a letter or digit.", span));
    }
    if (typeof value.title !== "string" || value.title.trim() === "") {
      problems.push(problem(`${path}/title`, "source-tour.stop", "Give the stop a non-empty title.", span));
    }
    if (!publicPage(value.page)) {
      problems.push(problem(`${path}/page`, "source-tour.page", "Write `page` as a repository-relative path or a credential-free https URL.", span));
    }
    if (source === undefined) {
      problems.push(problem(`${path}/source`, "source-tour.source", "Write `source` as an object with kind, span, and snapshot.", span));
    } else {
      problems.push(...sourceProblems(source, `${path}/source`));
    }
    if (typeof value.id === "string" && STOP_ID.test(value.id)) {
      if (seen.has(value.id)) {
        problems.push(problem(`${path}/id`, "source-tour.duplicate-stop", `Remove the second stop with id ${value.id}.`, span));
      } else {
        seen.add(value.id);
      }
    }
  });
  return problems;
}

/** Validates the public selection against the stops that exist. */
function publicProblems(stops: readonly SourceTourStopInput[], ids: readonly string[]): readonly SourceTourProblem[] {
  const problems: SourceTourProblem[] = [];
  const known = new Set(stops.filter((stop) => isRecord(stop) && typeof stop.id === "string").map((stop) => stop.id));
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (!known.has(id)) {
      problems.push(problem(`/public/${index}`, "source-tour.unknown-public", `Name a stop id the input declares, or remove ${id} from public.`));
    } else if (seen.has(id)) {
      problems.push(problem(`/public/${index}`, "source-tour.duplicate-public", `Remove the repeated public stop id ${id}.`));
    }
    seen.add(id);
  });
  return problems;
}

/** Every problem, in path then code order so a reversed input gives the same list. */
function ordered(problems: readonly SourceTourProblem[]): readonly SourceTourProblem[] {
  return [...problems].sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message));
}

/** The readable span, `file:line:column-endLine:endColumn`. */
function spanText(span: SourcePos): string {
  return `${span.file}:${span.line}:${span.column}-${span.endLine}:${span.endColumn}`;
}

/** One public stop, with its stable links and snapshot-bound status. */
function stopOf(stop: SourceTourStopInput, snapshot: string): SourceTourStop {
  const current = stop.source.snapshot === snapshot;
  const reason = current
    ? "The source is recorded at the current snapshot."
    : `The source is recorded at snapshot "${stop.source.snapshot}", not the current snapshot "${snapshot}".`;
  const anchor = `stop-${stop.id}`;
  return {
    id: stop.id,
    title: stop.title,
    page: stop.page,
    source: stop.source,
    status: current ? "current" : "stale",
    anchor,
    link: `${stop.page}#${anchor}`,
    sourceLink: `${stop.source.span.file}#L${stop.source.span.line}`,
    reason,
  };
}

/**
 * Builds the public tour from stops and the current snapshot. Every shape problem is reported before a report exists;
 * a stop recorded at another snapshot is a status, not a refusal, so a stale reference is visible without hiding the
 * stops around it.
 */
export function createSourceTour(input: SourceTourInput): SourceTourResult {
  const top = topProblems(input);
  if (top.length > 0) return { problems: ordered(top) };

  const stopIssues = stopProblems(input.stops);
  if (stopIssues.length > 0) return { problems: ordered(stopIssues) };
  const problems = ordered(publicProblems(input.stops, input.public));
  if (problems.length > 0) return { problems };

  const publicIds = new Set(input.public);
  const stops = input.stops
    .filter((stop) => publicIds.has(stop.id))
    .map((stop) => stopOf(stop, input.snapshot))
    .sort((a, b) => byCodePoint(a.id, b.id));
  const current = stops.filter((stop) => stop.status === "current").length;

  return {
    report: {
      version: VERSION,
      format: "mizzen-source-guided-tour",
      snapshot: input.snapshot,
      stops,
      current,
      stale: stops.length - current,
      withheld: input.stops.length - stops.length,
    },
    problems: [],
  };
}

/** The report as canonical JSON with one trailing LF; two producers give the same bytes. */
export function sourceTourJson(report: SourceTourReport): string {
  return `${canonicalJson(report)}\n`;
}

/** Escapes text for HTML text and attribute values. */
function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

/** The report as one deterministic HTML page, with a stable link per stop. */
export function sourceTourHtml(report: SourceTourReport): string {
  const lines: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Source-guided tour</title>",
    "</head>",
    "<body>",
    "<main>",
    "<h1>Source-guided tour</h1>",
    `<p class="snapshot">Snapshot <code>${escapeHtml(report.snapshot)}</code></p>`,
    `<p class="counts">${report.current} current, ${report.stale} stale, ${report.withheld} withheld.</p>`,
  ];
  if (report.stops.length === 0) lines.push('<p class="empty">No public stop is declared.</p>');
  else lines.push('<ol class="stops">');
  for (const stop of report.stops) {
    lines.push(`<li class="stop ${stop.status}" id="${escapeHtml(stop.anchor)}">`);
    lines.push(`<h2><a href="${escapeHtml(stop.link)}">${escapeHtml(stop.title)}</a></h2>`);
    lines.push(`<p class="kind">${stop.source.kind}</p>`);
    lines.push(`<p class="status ${stop.status}">${stop.status}. ${escapeHtml(stop.reason)}</p>`);
    lines.push(`<p class="source"><a href="${escapeHtml(stop.sourceLink)}"><code>${escapeHtml(spanText(stop.source.span))}</code></a></p>`);
    lines.push("</li>");
  }
  if (report.stops.length > 0) lines.push("</ol>");
  lines.push("</main>");
  lines.push("</body>");
  lines.push("</html>");
  return `${lines.join("\n")}\n`;
}
