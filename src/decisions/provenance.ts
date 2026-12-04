/**
 * The Decision Provenance Story (#1635, #1640, #1642): one public JSON document and HTML page that follow a decision
 * through its supersession chain, keep each predecessor's source sections, and show the semantic diff that replaced it.
 *
 * The story reads parsed `DecisionRecord` values and adds no second decision vocabulary. An id named by `supersedes`
 * that no record holds becomes an explicit `missing` step; a record the caller may not read becomes an explicit
 * `withheld` step. Neither is filled in, so a removed source is visible instead of silently shortening the history.
 * Private text and source values are replaced before they reach a diff or a page, using the same placeholders as the
 * public decision report.
 *
 * Building is synchronous and reads no file, network, clock, or environment.
 */
import type {
  DecisionProvenanceAlternative,
  DecisionProvenanceDiff,
  DecisionProvenanceDiffField,
  DecisionProvenanceGap,
  DecisionProvenanceInput,
  DecisionProvenanceProblem,
  DecisionProvenanceResult,
  DecisionProvenanceSection,
  DecisionProvenanceSectionName,
  DecisionProvenanceStep,
  DecisionProvenanceStory,
} from "../contracts/decision-provenance.ts";
import type { DecisionAlternative, DecisionEvidence, DecisionLink, DecisionRecord, DecisionText } from "../contracts/decisions.ts";
import type { SourcePos } from "../contracts/source.ts";
import { canonicalJson } from "../data/canonical.ts";
import { applyLifecycle } from "./lifecycle.ts";
import { isVisible, REDACTED_DECISION_ALTERNATIVE, REDACTED_DECISION_SOURCE, REDACTED_DECISION_TEXT } from "./public.ts";
import { formatSpan } from "../source/spans.ts";

/** The only input version this release reads. */
const VERSION = 1;

/** The keys version 1 names; anything else is refused instead of guessed. */
const INPUT_KEYS = ["version", "decision", "records", "allow"] as const;

/** The text sections in the order a source document reads. */
const SECTION_NAMES: readonly DecisionProvenanceSectionName[] = ["context", "decision", "rationale"];

/** The diff fields in the order the story reports them. */
const DIFF_FIELDS: readonly DecisionProvenanceDiffField[] = ["status", "context", "decision", "rationale", "alternative", "link", "evidence"];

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

/** A record's span when the value carries one, so a malformed input still gets a position. */
function posOf(value: unknown): SourcePos | undefined {
  if (!isRecord(value) || !isRecord(value.span)) return undefined;
  const span = value.span;
  return typeof span.file === "string" && typeof span.line === "number" && typeof span.column === "number"
    ? span as unknown as SourcePos
    : undefined;
}

/** One problem, with a JSON Pointer and a sentence that says what to write instead. */
function problem(path: string, code: string, message: string, pos?: SourcePos): DecisionProvenanceProblem {
  return { path, code, message, ...(pos === undefined ? {} : { pos }) };
}

/** Every problem in path, code, then message order, so a reversed record list gives the same list. */
function ordered(problems: readonly DecisionProvenanceProblem[]): readonly DecisionProvenanceProblem[] {
  return [...problems].sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message));
}

/** Validates the top-level shape and the record ids before a lifecycle is applied. */
function inputProblems(input: DecisionProvenanceInput): readonly DecisionProvenanceProblem[] {
  if (!isRecord(input)) return [problem("", "decision-provenance.version", "Supply an object with version 1.")];
  const problems: DecisionProvenanceProblem[] = [];
  if (input.version !== VERSION) {
    problems.push(problem("", "decision-provenance.version", "Set version to 1; this release reads no other version."));
  }
  for (const key of Object.keys(input)) {
    if (!(INPUT_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/${key}`, "decision-provenance.unknown-key", `Remove /${key}; version 1 does not name that field.`));
    }
  }
  if (typeof input.decision !== "string" || input.decision.trim() === "") {
    problems.push(problem("/decision", "decision-provenance.decision", "Supply the decision id to trace as a non-empty string."));
  }
  if (!Array.isArray(input.records)) {
    problems.push(problem("/records", "decision-provenance.records", "Supply `records` as a list of parsed decision records."));
  }
  if (input.allow !== undefined && !isIdList(input.allow)) {
    problems.push(problem("/allow", "decision-provenance.records", "Supply `allow` as a list of audiences, or omit it."));
  }
  if (!Array.isArray(input.records)) return problems;

  const seen = new Set<string>();
  input.records.forEach((value, index) => {
    const id = isRecord(value) && typeof value.id === "string" ? value.id.trim() : "";
    if (id === "") {
      problems.push(problem(`/records/${index}`, "decision-provenance.record", "Supply a parsed decision record with a non-empty id.", posOf(value)));
      return;
    }
    if (seen.has(id)) {
      problems.push(problem(`/records/${index}`, "decision-provenance.duplicate-record", `Remove the second record with id ${id}.`, posOf(value)));
      return;
    }
    seen.add(id);
  });
  return problems;
}

/** The text of a section, or the placeholder when the record does not publish it. */
function sectionText(text: DecisionText | undefined, published: boolean): string | undefined {
  if (text === undefined) return undefined;
  return published ? text.text : REDACTED_DECISION_TEXT;
}

/** The rejection of an alternative, or the placeholder when the record does not publish it. */
function rejectionText(alternative: DecisionAlternative | undefined, published: boolean): string | undefined {
  if (alternative?.rejectedBecause === undefined) return undefined;
  return published ? alternative.rejectedBecause.text : REDACTED_DECISION_ALTERNATIVE;
}

/** One section with its original span. */
function sectionOf(name: DecisionProvenanceSectionName, text: DecisionText, published: boolean): DecisionProvenanceSection {
  return { name, text: sectionText(text, published)!, span: formatSpan(text.span) };
}

/** One alternative with its sorted name and published rejection. */
function alternativeOf(alternative: DecisionAlternative, published: boolean): DecisionProvenanceAlternative {
  const rejection = rejectionText(alternative, published);
  return {
    name: alternative.name,
    ...(rejection === undefined ? {} : { rejectedBecause: rejection }),
    span: formatSpan(alternative.text.span),
  };
}

/** The text-section diff: added, removed, or changed, with both spans when both sides exist. */
function textDiff(field: "context" | "decision" | "rationale", before: DecisionRecord, after: DecisionRecord, beforePublished: boolean, afterPublished: boolean): DecisionProvenanceDiff[] {
  const left = before[field];
  const right = after[field];
  if (left === undefined && right === undefined) return [];
  const leftText = sectionText(left, beforePublished);
  const rightText = sectionText(right, afterPublished);
  if (left === undefined) {
    return [{ field, kind: "added", after: rightText!, afterSpan: formatSpan(right!.span) }];
  }
  if (right === undefined) {
    return [{ field, kind: "removed", before: leftText!, beforeSpan: formatSpan(left.span) }];
  }
  if (leftText === rightText) return [];
  return [{ field, kind: "changed", before: leftText!, after: rightText!, beforeSpan: formatSpan(left.span), afterSpan: formatSpan(right.span) }];
}

/** The alternative diff, keyed by the alternative name; the prose itself is not published by the decision contract. */
function alternativeDiff(before: DecisionRecord, after: DecisionRecord): DecisionProvenanceDiff[] {
  const out: DecisionProvenanceDiff[] = [];
  const left = new Map(before.alternatives.map((alternative) => [alternative.name, alternative]));
  const right = new Map(after.alternatives.map((alternative) => [alternative.name, alternative]));
  const names = [...new Set([...left.keys(), ...right.keys()])].sort(byCodePoint);
  for (const name of names) {
    const a = left.get(name);
    const b = right.get(name);
    const aReason = rejectionText(a, before.public);
    const bReason = rejectionText(b, after.public);
    if (a === undefined) {
      out.push({ field: "alternative", name, kind: "added", ...(bReason === undefined ? {} : { after: bReason }), afterSpan: formatSpan(b!.text.span) });
    } else if (b === undefined) {
      out.push({ field: "alternative", name, kind: "removed", ...(aReason === undefined ? {} : { before: aReason }), beforeSpan: formatSpan(a.text.span) });
    } else if (aReason !== bReason) {
      out.push({
        field: "alternative",
        name,
        kind: "changed",
        ...(aReason === undefined ? {} : { before: aReason }),
        ...(bReason === undefined ? {} : { after: bReason }),
        beforeSpan: formatSpan(a.text.span),
        afterSpan: formatSpan(b.text.span),
      });
    }
  }
  return out;
}

/** The stable key of a link, `kind:id`. */
function linkKey(link: DecisionLink): string {
  return `${link.kind}:${link.id}`;
}

/** The stable key of an evidence citation, `kind:value`. */
function evidenceKey(evidence: DecisionEvidence): string {
  return `${evidence.kind}:${evidence.value}`;
}

/** How a link was resolved: resolved, unknown, or never checked. */
function resolution(link: DecisionLink): string {
  if (link.resolved === undefined) return "unchecked";
  return link.resolved ? "resolved" : "unknown";
}

/** The link diff, keyed by stable id; a resolution change is reported beside an add or remove. */
function linkDiff(before: DecisionRecord, after: DecisionRecord): DecisionProvenanceDiff[] {
  const out: DecisionProvenanceDiff[] = [];
  const left = new Map(before.links.map((link) => [linkKey(link), link]));
  const right = new Map(after.links.map((link) => [linkKey(link), link]));
  const keys = [...new Set([...left.keys(), ...right.keys()])].sort(byCodePoint);
  for (const key of keys) {
    const a = left.get(key);
    const b = right.get(key);
    if (a === undefined) out.push({ field: "link", name: key, kind: "added" });
    else if (b === undefined) out.push({ field: "link", name: key, kind: "removed" });
    else if (resolution(a) !== resolution(b)) out.push({ field: "link", name: key, kind: "changed", before: resolution(a), after: resolution(b) });
  }
  return out;
}

/** The evidence diff, keyed by stable citation; a status change is reported beside an add or remove. */
function evidenceDiff(before: DecisionRecord, after: DecisionRecord): DecisionProvenanceDiff[] {
  const out: DecisionProvenanceDiff[] = [];
  const left = new Map(before.evidence.map((entry) => [evidenceKey(entry), entry]));
  const right = new Map(after.evidence.map((entry) => [evidenceKey(entry), entry]));
  const keys = [...new Set([...left.keys(), ...right.keys()])].sort(byCodePoint);
  for (const key of keys) {
    const a = left.get(key);
    const b = right.get(key);
    if (a === undefined) out.push({ field: "evidence", name: key, kind: "added" });
    else if (b === undefined) out.push({ field: "evidence", name: key, kind: "removed" });
    else if (a.status !== b.status) out.push({ field: "evidence", name: key, kind: "changed", before: a.status, after: b.status });
  }
  return out;
}

/** The semantic diff from the predecessor's document to this one, in a fixed field order. */
function diffOf(before: DecisionRecord, after: DecisionRecord): readonly DecisionProvenanceDiff[] {
  const entries: DecisionProvenanceDiff[] = [];
  if (before.status !== after.status) entries.push({ field: "status", kind: "changed", before: before.status, after: after.status });
  for (const field of SECTION_NAMES) entries.push(...textDiff(field, before, after, before.public, after.public));
  entries.push(...alternativeDiff(before, after), ...linkDiff(before, after), ...evidenceDiff(before, after));
  return entries.sort((a, b) => DIFF_FIELDS.indexOf(a.field) - DIFF_FIELDS.indexOf(b.field) || byCodePoint(a.name ?? "", b.name ?? "") || byCodePoint(a.kind, b.kind));
}

/** The latest predecessor by date then id, so a step with several predecessors has one deterministic comparison. */
function latest(ids: readonly string[], byId: ReadonlyMap<string, DecisionRecord>): string | undefined {
  return [...ids].sort((a, b) => {
    const left = byId.get(a);
    const right = byId.get(b);
    const leftKey = left === undefined ? `\u0000${a}` : `${left.date}\u0000${a}`;
    const rightKey = right === undefined ? `\u0000${b}` : `${right.date}\u0000${b}`;
    return byCodePoint(leftKey, rightKey);
  }).at(-1);
}

/** An empty step for an id that has no record or no readable record. */
function emptyStep(id: string, state: "missing" | "withheld"): DecisionProvenanceStep {
  return { id, state, sections: [], alternatives: [], links: [], evidence: [], supersedes: [], supersededBy: [], diff: [], redacted: false };
}

/** One present record as a public step, including the diff from its latest readable predecessor. */
function presentStep(record: DecisionRecord, byId: ReadonlyMap<string, DecisionRecord>, allow: readonly string[] | undefined): DecisionProvenanceStep {
  const published = record.public;
  const sections = SECTION_NAMES.flatMap((name) => {
    const text = record[name];
    return text === undefined ? [] : [sectionOf(name, text, published)];
  });
  const predecessor = latest(record.supersedes, byId);
  const previous = predecessor === undefined ? undefined : byId.get(predecessor);
  const compared = previous === undefined || !isVisible(previous, allow) ? undefined : previous;
  const redacted = !published && (
    record.rationale !== undefined ||
    record.context !== undefined ||
    record.decision !== undefined ||
    record.source.public !== true ||
    record.alternatives.some((alternative) => alternative.rejectedBecause !== undefined)
  );
  return {
    id: record.id,
    state: "present",
    title: record.title,
    status: record.status,
    date: record.date,
    source: published && record.source.public === true ? record.source.value : REDACTED_DECISION_SOURCE,
    span: formatSpan(record.span),
    sections,
    alternatives: [...record.alternatives].map((alternative) => alternativeOf(alternative, published)).sort((a, b) => byCodePoint(a.name, b.name)),
    links: [...record.links].sort((a, b) => byCodePoint(a.kind, b.kind) || byCodePoint(a.id, b.id)),
    evidence: [...record.evidence].sort((a, b) => byCodePoint(a.kind, b.kind) || byCodePoint(a.value, b.value) || byCodePoint(a.status, b.status)),
    supersedes: [...record.supersedes].sort(byCodePoint),
    supersededBy: [...record.supersededBy].sort(byCodePoint),
    ...(compared === undefined ? {} : { comparedTo: compared.id }),
    diff: compared === undefined ? [] : diffOf(compared, record),
    redacted,
  };
}

/** The id that names a missing predecessor, so the gap is positioned at the record that expected it. */
function namerOf(id: string, records: readonly DecisionRecord[], allow: readonly string[] | undefined): DecisionRecord | undefined {
  return records.find((record) => isVisible(record, allow) && record.supersedes.includes(id));
}

/** The record order: date then id, with a recordless id first. */
function orderKey(id: string, byId: ReadonlyMap<string, DecisionRecord>): string {
  const record = byId.get(id);
  return record === undefined ? `\u0000${id}` : `${record.date}\u0000${id}`;
}

/**
 * Builds the story. Shape problems stop the build before a timeline exists; a missing or withheld step is a state in
 * the story, not a refusal, so a removed source stays visible.
 */
export function createDecisionProvenanceStory(input: DecisionProvenanceInput): DecisionProvenanceResult {
  const problems = inputProblems(input);
  if (problems.length > 0) return { problems: ordered(problems) };

  const lifecycle = applyLifecycle(input.records);
  const byId = new Map(lifecycle.records.map((record) => [record.id, record]));
  if (lifecycle.cycles.length > 0) {
    const cycle = lifecycle.cycles[0]!;
    const first = byId.get(cycle[0]!);
    return {
      problems: [problem("", "decision-provenance.cycle", `A supersession cycle (${cycle.join(" -> ")}) cannot be rendered as a timeline. Remove the cycle before building the story.`, first?.span)],
    };
  }

  const allow = input.allow;
  const visible = (record: DecisionRecord | undefined): record is DecisionRecord => record !== undefined && isVisible(record, allow);

  const backward: string[] = [];
  const forward: string[] = [];
  const walkBack = (id: string, path: ReadonlySet<string>): void => {
    if (path.has(id)) return;
    const record = byId.get(id);
    if (visible(record)) {
      const next = new Set(path).add(id);
      for (const predecessor of [...record.supersedes].sort((a, b) => byCodePoint(orderKey(a, byId), orderKey(b, byId)))) {
        walkBack(predecessor, next);
      }
    }
    backward.push(id);
  };
  const walkForward = (id: string, path: ReadonlySet<string>): void => {
    if (path.has(id)) return;
    const record = byId.get(id);
    if (!visible(record)) return;
    const next = new Set(path).add(id);
    for (const successor of [...record.supersededBy].sort((a, b) => byCodePoint(orderKey(a, byId), orderKey(b, byId)))) {
      forward.push(successor);
      walkForward(successor, next);
    }
  };
  walkBack(input.decision.trim(), new Set());
  walkForward(input.decision.trim(), new Set());

  const ids: string[] = [];
  const seen = new Set<string>();
  for (const id of [...backward, ...forward]) {
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }

  const steps = ids.map((id): DecisionProvenanceStep => {
    const record = byId.get(id);
    if (record === undefined) return emptyStep(id, "missing");
    if (!isVisible(record, allow)) return emptyStep(id, "withheld");
    return presentStep(record, byId, allow);
  });

  const gaps: DecisionProvenanceGap[] = [];
  for (const step of steps) {
    if (step.state === "present") continue;
    if (step.state === "missing") {
      const namer = namerOf(step.id, lifecycle.records, allow);
      gaps.push({
        id: step.id,
        state: "missing",
        code: "decision-provenance.missing",
        message: `Decision "${step.id}" is named by this history but no record is present; supply its record instead of leaving the step empty.`,
        ...(namer === undefined ? {} : { pos: namer.span }),
      });
    } else {
      gaps.push({
        id: step.id,
        state: "withheld",
        code: "decision-provenance.withheld",
        message: `Decision "${step.id}" is withheld from this caller; no title, text, or source is published.`,
      });
    }
  }

  const story: DecisionProvenanceStory = {
    version: VERSION,
    format: "mizzen-decision-provenance-story",
    decision: input.decision.trim(),
    complete: gaps.length === 0,
    steps,
    gaps,
    withheld: steps.filter((step) => step.state === "withheld").length,
  };
  return { story, problems: [] };
}

/** The story as canonical JSON with one trailing LF; two producers give the same bytes. */
export function decisionProvenanceStoryJson(story: DecisionProvenanceStory): string {
  return `${canonicalJson(story)}\n`;
}

/** Escapes text for HTML text and attribute values. */
function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

/** The anchor of one step. */
function anchor(id: string): string {
  return `step-${escapeHtml(id)}`;
}

/** One step's source span as a link to `file#line`. */
function spanLine(span: string): string {
  const [file, line] = span.split(":");
  return `<p class="source"><a href="${escapeHtml(`${file}#L${line}`)}"><code>${escapeHtml(span)}</code></a></p>`;
}

/** The edges to predecessor and successor steps. */
function edges(step: DecisionProvenanceStep): string {
  const parts: string[] = [];
  if (step.supersedes.length > 0) {
    parts.push(`Replaces ${step.supersedes.map((id) => `<a href="#${anchor(id)}">${escapeHtml(id)}</a>`).join(", ")}.`);
  }
  if (step.supersededBy.length > 0) {
    parts.push(`Replaced by ${step.supersededBy.map((id) => `<a href="#${anchor(id)}">${escapeHtml(id)}</a>`).join(", ")}.`);
  }
  return parts.length === 0 ? "" : `<p class="edges">${parts.join(" ")}</p>`;
}

/** One diff entry as readable HTML. */
function diffLine(entry: DecisionProvenanceDiff): string {
  const name = entry.name === undefined ? "" : ` <code>${escapeHtml(entry.name)}</code>`;
  const before = entry.before === undefined ? "" : ` <span class="before">${escapeHtml(entry.before)}</span>`;
  const after = entry.after === undefined ? "" : ` <span class="after">${escapeHtml(entry.after)}</span>`;
  return `<li class="diff ${entry.kind}"><code>${escapeHtml(entry.field)}</code>${name}: ${entry.kind}${before}${after}</li>`;
}

/** One present step's article. */
function presentHtml(step: DecisionProvenanceStep): string[] {
  const lines: string[] = [`<article class="step present" id="${anchor(step.id)}">`];
  lines.push(`<h2><code>${escapeHtml(step.id)}</code> ${escapeHtml(step.title ?? "")}</h2>`);
  lines.push(`<p class="meta"><span class="status">${escapeHtml(step.status ?? "")}</span> <time>${escapeHtml(step.date ?? "")}</time></p>`);
  lines.push(`<p class="source-value">${escapeHtml(step.source ?? "")}</p>`);
  if (step.span !== undefined) lines.push(spanLine(step.span));
  for (const section of step.sections) {
    lines.push(`<section class="section ${section.name}">`);
    lines.push(`<h3>${section.name[0]!.toUpperCase()}${section.name.slice(1)}</h3>`);
    lines.push(`<p>${escapeHtml(section.text)}</p>`);
    lines.push(`<p class="span"><code>${escapeHtml(section.span)}</code></p>`);
    lines.push("</section>");
  }
  if (step.alternatives.length > 0) {
    lines.push('<ul class="alternatives">');
    for (const alternative of step.alternatives) {
      const reason = alternative.rejectedBecause === undefined ? "" : ` — ${escapeHtml(alternative.rejectedBecause)}`;
      lines.push(`<li><strong>${escapeHtml(alternative.name)}</strong>${reason} <code>${escapeHtml(alternative.span)}</code></li>`);
    }
    lines.push("</ul>");
  }
  if (step.links.length > 0) {
    lines.push(`<p class="links">Links: ${step.links.map((link) => `<code>${escapeHtml(linkKey(link))}</code>`).join(", ")}.</p>`);
  }
  if (step.evidence.length > 0) {
    lines.push(`<p class="evidence">Evidence: ${step.evidence.map((entry) => `<code>${escapeHtml(evidenceKey(entry))}</code> (${escapeHtml(entry.status)})`).join(", ")}.</p>`);
  }
  const relation = edges(step);
  if (relation !== "") lines.push(relation);
  if (step.comparedTo !== undefined) {
    lines.push(`<section class="diff">`);
    lines.push(`<h3>Changes from <a href="#${anchor(step.comparedTo)}">${escapeHtml(step.comparedTo)}</a></h3>`);
    if (step.diff.length === 0) lines.push("<p>No semantic change.</p>");
    else {
      lines.push('<ul class="diff-list">');
      for (const entry of step.diff) lines.push(diffLine(entry));
      lines.push("</ul>");
    }
    lines.push("</section>");
  }
  lines.push("</article>");
  return lines;
}

/** An article for a step that has no readable record; it publishes no invented title, text, or date. */
function absentHtml(step: DecisionProvenanceStep): string[] {
  const message = step.state === "missing"
    ? "No decision record with this id is present in this snapshot; the step is not filled in."
    : "This decision record is withheld from this caller; no title, text, or source is published.";
  return [
    `<article class="step ${step.state}" id="${anchor(step.id)}">`,
    `<h2><code>${escapeHtml(step.id)}</code> <span class="state">${step.state}</span></h2>`,
    `<p class="gap">${message}</p>`,
    "</article>",
  ];
}

/** The story as one deterministic HTML page, linking each step to its source, predecessor, and successor. */
export function decisionProvenanceStoryHtml(story: DecisionProvenanceStory): string {
  const lines: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Decision provenance story</title>",
    "</head>",
    "<body>",
    "<main>",
    "<h1>Decision provenance story</h1>",
    `<p class="decision">Tracing <code>${escapeHtml(story.decision)}</code>.</p>`,
    `<p class="completeness">Complete: ${story.complete ? "yes" : "no"}.</p>`,
  ];
  for (const step of story.steps) {
    for (const line of step.state === "present" ? presentHtml(step) : absentHtml(step)) lines.push(line);
  }
  if (story.gaps.length > 0) {
    lines.push('<section class="gaps">');
    lines.push("<h2>Gaps</h2>");
    lines.push("<ul>");
    for (const gap of story.gaps) lines.push(`<li class="gap ${gap.state}"><code>${escapeHtml(gap.id)}</code>: ${escapeHtml(gap.code)}. ${escapeHtml(gap.message)}</li>`);
    lines.push("</ul>");
    lines.push("</section>");
  }
  lines.push(`<p class="withheld">${story.withheld} step${story.withheld === 1 ? "" : "s"} withheld from public output.</p>`);
  lines.push("</main>");
  lines.push("</body>");
  lines.push("</html>");
  return `${lines.join("\n")}\n`;
}
