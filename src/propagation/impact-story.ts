/**
 * The Change Impact Story (#1647): a public JSON document and HTML page that compares declared predictions with
 * recorded build or propagation observations. A node exists only where both name the same kind and target, and it
 * carries the observation's changed span. A prediction with no observation is `unmatched`; an observation with no
 * public prediction is a `difference`. Evidence is read by the versioned evidence vocabulary, so a node is
 * `confirmed` only by a `verified` record for the change's target snapshot.
 *
 * Building is synchronous and reads no file, network, clock, or environment.
 */
import type {
  ChangeImpactChange,
  ChangeImpactCitation,
  ChangeImpactDifference,
  ChangeImpactKind,
  ChangeImpactNode,
  ChangeImpactObservation,
  ChangeImpactPrediction,
  ChangeImpactSpan,
  ChangeImpactCounts,
  ChangeImpactStoryInput,
  ChangeImpactStoryProblem,
  ChangeImpactStoryResult,
  ChangeImpactStory,
  ChangeImpactUnmatched,
} from "../contracts/change-impact-story.ts";
import type { ChangeEnvelope } from "../contracts/edit-transaction.ts";
import type { EvidenceEntryInput, EvidenceRecord } from "../contracts/evidence.ts";
import type { SourcePos } from "../contracts/source.ts";
import { canonicalJson } from "../data/lock.ts";
import { checkAsOf } from "../dates/as-of.ts";
import { readEvidenceVocabulary } from "../evidence/vocabulary.ts";

/** The only input version this release reads. */
const VERSION = 1;

/** The keys version 1 names; anything else is refused instead of guessed. */
const INPUT_KEYS = ["version", "change", "asOf", "maxAgeDays", "public", "predictions", "observations", "evidence"] as const;

/** The kinds a prediction or observation may name. */
const KINDS: readonly ChangeImpactKind[] = ["page", "section", "symbol", "record", "consumer"];

/** The changes an observation may record. */
const CHANGES: readonly ChangeImpactChange[] = ["added", "removed", "changed", "moved"];

/** Where each scoped kind is declared inside the envelope. A consumer is not a repository reference. */
const KIND_SCOPE: Readonly<Record<ChangeImpactKind, "pages" | "blocks" | "symbols" | "records" | undefined>> = {
  page: "pages",
  section: "blocks",
  symbol: "symbols",
  record: "records",
  consumer: undefined,
};

/** The fixed sentence a recorded observation gets when no public prediction named it. */
const DIFFERENCE_REASON = "The recorded output names this target and no public prediction does.";

/** An object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A list of strings. */
function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/** A non-empty string. */
function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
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

/** A valid inclusive span in a repository-relative file. */
function validSpan(value: unknown): value is ChangeImpactSpan {
  if (!isRecord(value) || typeof value.file !== "string" || !relativePath(value.file)) return false;
  if (!Number.isInteger(value.startLine) || !Number.isInteger(value.endLine)) return false;
  return (value.startLine as number) >= 1 && (value.endLine as number) >= (value.startLine as number);
}

/** A valid inclusive source position in a repository-relative file. */
function validSourcePos(value: unknown): value is SourcePos {
  if (!isRecord(value) || typeof value.file !== "string" || !relativePath(value.file)) return false;
  const numbers = [value.line, value.column, value.endLine, value.endColumn];
  if (!numbers.every((entry) => Number.isInteger(entry) && (entry as number) >= 1)) return false;
  return (value.endLine as number) > (value.line as number)
    || ((value.endLine as number) === (value.line as number) && (value.endColumn as number) >= (value.column as number));
}

/** The source position a duplicate observation is reported at. */
function posOf(span: ChangeImpactSpan): SourcePos {
  return { file: span.file, line: span.startLine, column: 1, endLine: span.endLine, endColumn: 1 };
}

/** A credential-free `https:` origin, the only evidence source a public story may print. */
function publicOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

/** One problem, with a JSON Pointer and a sentence that says what to write instead. */
function problem(path: string, code: string, message: string, pos?: SourcePos): ChangeImpactStoryProblem {
  return { path, code, message, ...(pos === undefined ? {} : { pos }) };
}

/** True when the value is a parsed envelope with the fields the story reads. */
function usableEnvelope(value: unknown): value is ChangeEnvelope {
  if (!isRecord(value) || !nonEmpty(value.id) || !isRecord(value.source)) return false;
  const source = value.source;
  if (!isRecord(source.repository)) return false;
  if (!nonEmpty(source.repository.id) || !nonEmpty(source.repository.commit) || !nonEmpty(source.repository.build)) return false;
  if (typeof source.path !== "string" || !relativePath(source.path)) return false;
  if (source.span !== undefined && !validSourcePos(source.span)) return false;
  if (!isRecord(value.base) || !nonEmpty(value.base.id) || !isRecord(value.target) || !nonEmpty(value.target.id)) return false;
  if (!isRecord(value.scope)) return false;
  for (const list of ["pages", "blocks", "symbols", "records", "files"] as const) {
    if (!isStringList(value.scope[list]) || !value.scope[list].every(nonEmpty)) return false;
  }
  return Array.isArray(value.evidence) && value.evidence.every((entry) =>
    isRecord(entry) && nonEmpty(entry.id) && nonEmpty(entry.ref) && nonEmpty(entry.snapshot));
}

/** Validates the top-level shape before any prediction is read. */
function topProblems(input: ChangeImpactStoryInput): readonly ChangeImpactStoryProblem[] {
  if (!isRecord(input)) return [problem("", "change-impact-story.version", "Supply an object with version 1.")];
  const problems: ChangeImpactStoryProblem[] = [];
  if (input.version !== VERSION) {
    problems.push(problem("", "change-impact-story.version", "Set version to 1; this release reads no other version."));
  }
  for (const key of Object.keys(input)) {
    if (!(INPUT_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/${key}`, "change-impact-story.unknown-key", `Remove /${key}; version 1 does not name that field.`));
    }
  }
  if (!usableEnvelope(input.change)) {
    problems.push(problem("/change", "change-impact-story.change", "Supply a parsed ChangeEnvelope with an id, a source, two snapshots, a scope, and evidence."));
  }
  if (typeof input.asOf !== "string" || checkAsOf(input.asOf) !== undefined) {
    problems.push(problem("/asOf", "change-impact-story.as-of", "Supply a single day as `asOf`, written YYYY-MM-DD."));
  }
  if (!Number.isInteger(input.maxAgeDays) || input.maxAgeDays < 0) {
    problems.push(problem("/maxAgeDays", "change-impact-story.max-age", "Supply `maxAgeDays` as a non-negative whole number."));
  }
  if (!isStringList(input.public)) {
    problems.push(problem("/public", "change-impact-story.type", "Supply `public` as a list of prediction ids."));
  }
  if (!Array.isArray(input.predictions)) {
    problems.push(problem("/predictions", "change-impact-story.type", "Supply `predictions` as a list of prediction objects."));
  }
  if (!Array.isArray(input.observations)) {
    problems.push(problem("/observations", "change-impact-story.type", "Supply `observations` as a list of observation objects."));
  }
  if (!Array.isArray(input.evidence)) {
    problems.push(problem("/evidence", "change-impact-story.type", "Supply `evidence` as a list of evidence entries."));
  }
  return problems;
}

/** Validates every prediction's fields, uniqueness, declared evidence, and declared scope. */
function predictionProblems(change: ChangeEnvelope, predictions: readonly ChangeImpactPrediction[]): readonly ChangeImpactStoryProblem[] {
  const problems: ChangeImpactStoryProblem[] = [];
  const declared = new Set(change.evidence.map((entry) => entry.id));
  const ids = new Set<string>();
  const keys = new Set<string>();
  predictions.forEach((value, index) => {
    const path = `/predictions/${index}`;
    if (!isRecord(value)) {
      problems.push(problem(path, "change-impact-story.prediction", "Write every prediction as an object with id, kind, target, reason, and evidence."));
      return;
    }
    if (!nonEmpty(value.id)) problems.push(problem(`${path}/id`, "change-impact-story.prediction", "Give the prediction a non-empty id."));
    if (!KINDS.includes(value.kind as ChangeImpactKind)) {
      problems.push(problem(`${path}/kind`, "change-impact-story.prediction", `Name kind as one of ${KINDS.join(", ")}.`));
    }
    if (!nonEmpty(value.target)) problems.push(problem(`${path}/target`, "change-impact-story.prediction", "Give the prediction a non-empty target."));
    if (!nonEmpty(value.reason)) problems.push(problem(`${path}/reason`, "change-impact-story.prediction", "State why the target is expected to change."));
    if (!isStringList(value.evidence) || value.evidence.length === 0 || value.evidence.some((id) => !nonEmpty(id))) {
      problems.push(problem(`${path}/evidence`, "change-impact-story.prediction", "Cite at least one non-empty envelope evidence id."));
    }
    if (nonEmpty(value.id)) {
      if (ids.has(value.id)) problems.push(problem(`${path}/id`, "change-impact-story.duplicate-prediction", `Remove the second prediction with id ${value.id}.`));
      ids.add(value.id);
    }
    if (KINDS.includes(value.kind as ChangeImpactKind) && nonEmpty(value.target)) {
      const key = `${value.kind}\u0000${value.target}`;
      if (keys.has(key)) problems.push(problem(`${path}/target`, "change-impact-story.duplicate-prediction", `Keep one prediction for ${value.kind} ${value.target}.`));
      keys.add(key);
    }
    if (isStringList(value.evidence)) {
      value.evidence.forEach((id, index) => {
        if (!declared.has(id)) {
          problems.push(problem(`${path}/evidence/${index}`, "change-impact-story.unknown-evidence", `Cite an id the envelope declares, or add ${id} to its evidence.`));
        }
      });
    }
    const list = KIND_SCOPE[value.kind as ChangeImpactKind];
    if (list !== undefined && nonEmpty(value.target) && !(change.scope[list] as readonly string[]).includes(value.target)) {
      problems.push(problem(`${path}/target`, "change-impact-story.out-of-scope", `Add ${value.target} to the envelope's scope.${list}, or remove the prediction.`));
    }
  });
  return problems;
}

/** Validates every observation's fields, span, and uniqueness. */
function observationProblems(observations: readonly ChangeImpactObservation[]): readonly ChangeImpactStoryProblem[] {
  const problems: ChangeImpactStoryProblem[] = [];
  const keys = new Set<string>();
  observations.forEach((value, index) => {
    const path = `/observations/${index}`;
    if (!isRecord(value)) {
      problems.push(problem(path, "change-impact-story.observation", "Write every observation as an object with kind, target, and change."));
      return;
    }
    if (!KINDS.includes(value.kind as ChangeImpactKind)) {
      problems.push(problem(`${path}/kind`, "change-impact-story.observation", `Name kind as one of ${KINDS.join(", ")}.`));
    }
    if (!nonEmpty(value.target)) problems.push(problem(`${path}/target`, "change-impact-story.observation", "Give the observation a non-empty target."));
    if (!CHANGES.includes(value.change as ChangeImpactChange)) {
      problems.push(problem(`${path}/change`, "change-impact-story.observation", `Name change as one of ${CHANGES.join(", ")}.`));
    }
    const span = value.span === undefined ? undefined : validSpan(value.span) ? value.span : null;
    if (span === null) {
      problems.push(problem(`${path}/span`, "change-impact-story.span", "Write the span as a repository-relative line range with 1-based inclusive lines."));
    }
    if (KINDS.includes(value.kind as ChangeImpactKind) && nonEmpty(value.target)) {
      const key = `${value.kind}\u0000${value.target}`;
      if (keys.has(key)) {
        problems.push(problem(path, "change-impact-story.duplicate-observation", `Keep one observation for ${value.kind} ${value.target}.`, span === undefined || span === null ? undefined : posOf(span)));
      }
      keys.add(key);
    }
  });
  return problems;
}

/** Validates the public selection against the predictions that exist. */
function publicProblems(predictions: readonly ChangeImpactPrediction[], ids: readonly string[]): readonly ChangeImpactStoryProblem[] {
  const problems: ChangeImpactStoryProblem[] = [];
  const known = new Set(predictions.filter((prediction) => isRecord(prediction) && nonEmpty(prediction.id)).map((prediction) => prediction.id));
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (!known.has(id)) {
      problems.push(problem(`/public/${index}`, "change-impact-story.unknown-public", `Name a prediction id the input declares, or remove ${id} from public.`));
    } else if (seen.has(id)) {
      problems.push(problem(`/public/${index}`, "change-impact-story.duplicate-public", `Remove the repeated public prediction id ${id}.`));
    }
    seen.add(id);
  });
  return problems;
}

/** True for an `EvidenceEntryInput` the vocabulary can read without a crash. */
function usableEntry(value: unknown): value is EvidenceEntryInput {
  if (!isRecord(value) || !nonEmpty(value.id) || !nonEmpty(value.snapshot)) return false;
  if (!isRecord(value.source) || typeof value.source.kind !== "string" || typeof value.source.origin !== "string") return false;
  if (value.executedAt !== undefined && typeof value.executedAt !== "string") return false;
  if (value.observation !== undefined && !isRecord(value.observation)) return false;
  return value.pos === undefined || validSourcePos(value.pos);
}

/** Validates every evidence entry before the vocabulary sees it. */
function evidenceProblems(entries: readonly EvidenceEntryInput[]): readonly ChangeImpactStoryProblem[] {
  const problems: ChangeImpactStoryProblem[] = [];
  entries.forEach((entry, index) => {
    if (!usableEntry(entry)) {
      problems.push(problem(`/evidence/${index}`, "change-impact-story.evidence", "Supply an evidence entry with an id, a source, and a snapshot."));
    }
  });
  return problems;
}

/** Every problem, in path then code order so a reversed input gives the same list. */
function ordered(problems: readonly ChangeImpactStoryProblem[]): readonly ChangeImpactStoryProblem[] {
  return [...problems].sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message));
}

/** One evidence record as the public story shows it, with a source only when that origin is public. */
function citationOf(record: EvidenceRecord): ChangeImpactCitation {
  const source = record.source;
  return {
    id: record.id,
    state: record.status,
    resolved: record.status === "verified",
    reason: record.reason.message,
    ...(source !== undefined && publicOrigin(source.origin) ? { source: source.origin } : {}),
  };
}

/** The observation key the story matches on. */
function keyOf(entry: { readonly kind: ChangeImpactKind; readonly target: string }): string {
  return `${entry.kind}\u0000${entry.target}`;
}

/** The status of a matched node: confirmed only by at least one verified citation. */
function statusOf(evidence: readonly ChangeImpactCitation[]): "confirmed" | "unverified" {
  return evidence.some((citation) => citation.resolved) ? "confirmed" : "unverified";
}

/** Compares two observations in the story's stable order. */
function compareObservations(a: ChangeImpactObservation, b: ChangeImpactObservation): number {
  return byCodePoint(a.kind, b.kind) || byCodePoint(a.target, b.target) || byCodePoint(a.change, b.change);
}

/** The counts the public story publishes. */
function countsOf(input: {
  readonly predictions: number;
  readonly impacts: readonly ChangeImpactNode[];
  readonly unmatched: readonly ChangeImpactUnmatched[];
  readonly differences: readonly ChangeImpactDifference[];
  readonly observed: number;
  readonly withheld: number;
}): ChangeImpactCounts {
  const confirmed = input.impacts.filter((impact) => impact.status === "confirmed").length;
  return {
    predictions: input.predictions,
    confirmed,
    unverified: input.impacts.length - confirmed,
    unmatched: input.unmatched.length,
    differences: input.differences.length,
    observed: input.observed,
    withheld: input.withheld,
  };
}

/**
 * Builds the public story from a parsed change, declared predictions, recorded observations, and the versioned evidence
 * vocabulary. Every shape problem is reported before a story exists, because a story over a guessed shape would not be
 * the one a consumer reads.
 */
export function createChangeImpactStory(input: ChangeImpactStoryInput): ChangeImpactStoryResult {
  const top = topProblems(input);
  if (top.length > 0) return { problems: ordered(top) };

  const problems = ordered([
    ...predictionProblems(input.change, input.predictions),
    ...observationProblems(input.observations),
    ...publicProblems(input.predictions, input.public),
    ...evidenceProblems(input.evidence),
  ]);
  if (problems.length > 0) return { problems };

  const publicIds = new Set(input.public);
  const publicPredictions = input.predictions.filter((prediction) => publicIds.has(prediction.id));
  const required = [...new Set(publicPredictions.flatMap((prediction) => prediction.evidence))].sort(byCodePoint);
  const vocabulary = readEvidenceVocabulary({
    snapshot: input.change.target.id,
    asOf: input.asOf,
    maxAgeDays: input.maxAgeDays,
    required,
    entries: input.evidence,
  });
  const records = new Map(vocabulary.records.map((record) => [record.id, record]));
  const citationsOf = (prediction: ChangeImpactPrediction): ChangeImpactCitation[] =>
    [...prediction.evidence]
      .sort(byCodePoint)
      .map((id) => citationOf(records.get(id) as EvidenceRecord));

  const observations = new Map(input.observations.map((observation) => [keyOf(observation), observation]));
  const predictionByKey = new Map(input.predictions.map((prediction) => [keyOf(prediction), prediction]));
  const impacts: ChangeImpactNode[] = [];
  const differences: ChangeImpactDifference[] = [];
  for (const observation of [...input.observations].sort(compareObservations)) {
    const prediction = predictionByKey.get(keyOf(observation));
    if (prediction === undefined) {
      differences.push({
        kind: observation.kind,
        target: observation.target,
        change: observation.change,
        reason: DIFFERENCE_REASON,
        ...(observation.span === undefined ? {} : { span: observation.span }),
      });
      continue;
    }
    if (!publicIds.has(prediction.id)) continue;
    const evidence = citationsOf(prediction);
    impacts.push({
      kind: observation.kind,
      target: observation.target,
      status: statusOf(evidence),
      reason: prediction.reason,
      evidence,
      change: observation.change,
      ...(observation.span === undefined ? {} : { span: observation.span }),
    });
  }

  const unmatched: ChangeImpactUnmatched[] = publicPredictions
    .filter((prediction) => !observations.has(keyOf(prediction)))
    .map((prediction) => ({
      prediction: prediction.id,
      kind: prediction.kind,
      target: prediction.target,
      reason: prediction.reason,
      evidence: citationsOf(prediction),
    }))
    .sort((a, b) => byCodePoint(a.prediction, b.prediction));

  impacts.sort((a, b) => byCodePoint(a.kind, b.kind) || byCodePoint(a.target, b.target));
  return {
    story: {
      version: VERSION,
      format: "mizzen-change-impact-story",
      change: {
        id: input.change.id,
        source: input.change.source,
        base: input.change.base.id,
        target: input.change.target.id,
      },
      counts: countsOf({
        predictions: publicPredictions.length,
        impacts,
        unmatched,
        differences,
        observed: input.observations.length,
        withheld: input.predictions.length - publicPredictions.length,
      }),
      impacts,
      unmatched,
      differences,
    },
    problems: [],
  };
}

/** The story as canonical JSON with one trailing LF; two producers give the same bytes. */
export function changeImpactStoryJson(story: ChangeImpactStory): string {
  return `${canonicalJson(story)}\n`;
}

/** Escapes text for HTML text and attribute values. */
function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

/** The readable span, `file:startLine-endLine`. */
function spanText(span: ChangeImpactSpan): string {
  return `${span.file}:${span.startLine}-${span.endLine}`;
}

/** One evidence list as deterministic HTML. */
function evidenceHtml(evidence: readonly ChangeImpactCitation[]): string[] {
  if (evidence.length === 0) return ["<p class=\"evidence empty\">No evidence is cited.</p>"];
  const lines = ["<ul class=\"evidence\">"];
  for (const citation of evidence) {
    const source = citation.source === undefined ? "" : ` <a href="${escapeHtml(citation.source)}">source</a>`;
    lines.push(`<li class="evidence ${citation.state}"><code>${escapeHtml(citation.id)}</code>: ${citation.state}. ${escapeHtml(citation.reason)}${source}</li>`);
  }
  lines.push("</ul>");
  return lines;
}

/** The story as one deterministic HTML page, with a link to each changed span. */
export function changeImpactStoryHtml(story: ChangeImpactStory): string {
  const counts = story.counts;
  const lines: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Change impact story</title>",
    "</head>",
    "<body>",
    "<main>",
    "<h1>Change impact story</h1>",
    `<p class="change">Change <code>${escapeHtml(story.change.id)}</code> in <code>${escapeHtml(story.change.source.path)}</code></p>`,
    `<p class="snapshots">Base <code>${escapeHtml(story.change.base)}</code> to target <code>${escapeHtml(story.change.target)}</code></p>`,
    `<p class="counts">${counts.confirmed} confirmed, ${counts.unverified} unverified, ${counts.unmatched} unmatched prediction${counts.unmatched === 1 ? "" : "s"}, ${counts.differences} observed difference${counts.differences === 1 ? "" : "s"}.</p>`,
    "<h2>Impacts</h2>",
  ];
  if (story.impacts.length === 0) lines.push('<p class="empty">No prediction matched a recorded observation.</p>');
  for (const impact of story.impacts) {
    lines.push(`<article class="impact ${impact.status}" id="impact-${escapeHtml(impact.kind)}-${escapeHtml(impact.target)}">`);
    lines.push(`<h3><code>${escapeHtml(impact.kind)} ${escapeHtml(impact.target)}</code> <span class="status">${impact.status}</span></h3>`);
    lines.push(`<p class="reason">${escapeHtml(impact.reason)}</p>`);
    lines.push(`<p class="change">${impact.change}${impact.span === undefined ? "" : ` at <a href="${escapeHtml(`${impact.span.file}#L${impact.span.startLine}`)}"><code>${escapeHtml(spanText(impact.span))}</code></a>`}</p>`);
    lines.push(...evidenceHtml(impact.evidence));
    lines.push("</article>");
  }
  lines.push("<h2>Unmatched predictions</h2>");
  if (story.unmatched.length === 0) lines.push('<p class="empty">Every public prediction was observed.</p>');
  for (const unmatched of story.unmatched) {
    lines.push(`<article class="prediction unmatched" id="unmatched-${escapeHtml(unmatched.prediction)}">`);
    lines.push(`<h3><code>${escapeHtml(unmatched.kind)} ${escapeHtml(unmatched.target)}</code> <span class="status">unmatched</span></h3>`);
    lines.push(`<p class="reason">${escapeHtml(unmatched.reason)}</p>`);
    lines.push(...evidenceHtml(unmatched.evidence));
    lines.push("</article>");
  }
  lines.push("<h2>Observed differences</h2>");
  if (story.differences.length === 0) lines.push('<p class="empty">Every recorded observation was predicted.</p>');
  for (const difference of story.differences) {
    lines.push(`<article class="difference" id="difference-${escapeHtml(difference.kind)}-${escapeHtml(difference.target)}">`);
    lines.push(`<h3><code>${escapeHtml(difference.kind)} ${escapeHtml(difference.target)}</code> <span class="status">${difference.change}</span></h3>`);
    lines.push(`<p class="reason">${escapeHtml(difference.reason)}</p>`);
    if (difference.span !== undefined) {
      lines.push(`<p class="span"><a href="${escapeHtml(`${difference.span.file}#L${difference.span.startLine}`)}"><code>${escapeHtml(spanText(difference.span))}</code></a></p>`);
    }
    lines.push("</article>");
  }
  lines.push(`<p class="withheld">${counts.withheld} prediction${counts.withheld === 1 ? "" : "s"} withheld from public output.</p>`);
  lines.push("</main>");
  lines.push("</body>");
  lines.push("</html>");
  return `${lines.join("\n")}\n`;
}
