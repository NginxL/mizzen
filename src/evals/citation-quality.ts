/**
 * The Citation Quality Lab (#1654): score externally supplied answers against snapshot-bound block evidence, claim by
 * claim, and publish one canonical JSON document and one HTML page.
 *
 * A claim is `supported` only when every citation names a block recorded at the report snapshot and the quote occurs
 * in that block. A stale, missing, or unmatched citation makes the claim `invalid`, so one plausible sentence never
 * raises the score. A claim with no citation is `uncited`, and a stated unknown is `unknown`; neither is supported.
 * Only answer ids named in `public` are rendered; a withheld answer leaves a count behind, never its content.
 *
 * Building is synchronous and reads no file, network, clock, or environment.
 */
import type {
  CitationQualityAnswer,
  CitationQualityAnswerInput,
  CitationQualityBlockInput,
  CitationQualityClaim,
  CitationQualityClaimCounts,
  CitationQualityClaimInput,
  CitationQualityClaimStatus,
  CitationQualityCitation,
  CitationQualityCitationInput,
  CitationQualityCitationState,
  CitationQualityCounts,
  CitationQualityInput,
  CitationQualityProblem,
  CitationQualityReport,
  CitationQualityResult,
  CitationQualityScore,
} from "../contracts/citation-quality.ts";
import type { SourcePos } from "../contracts/source.ts";
import { canonicalJson } from "../data/canonical.ts";

/** The only input version this release reads. */
const VERSION = 1;

/** The keys version 1 names; anything else is refused instead of guessed. */
const INPUT_KEYS = ["version", "snapshot", "public", "blocks", "answers"] as const;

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

/** One problem, with a JSON Pointer and a sentence that says what to write instead. */
function problem(path: string, code: string, message: string, pos?: SourcePos): CitationQualityProblem {
  return { path, code, message, ...(pos === undefined ? {} : { pos }) };
}

/** Validates the top-level shape before any block or answer is read. */
function topProblems(input: CitationQualityInput): readonly CitationQualityProblem[] {
  if (!isRecord(input)) return [problem("", "citation-quality.version", "Supply an object with version 1.")];
  const problems: CitationQualityProblem[] = [];
  if (input.version !== VERSION) {
    problems.push(problem("", "citation-quality.version", "Set version to 1; this release reads no other version."));
  }
  for (const key of Object.keys(input)) {
    if (!(INPUT_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/${key}`, "citation-quality.unknown-key", `Remove /${key}; version 1 does not name that field.`));
    }
  }
  if (typeof input.snapshot !== "string" || input.snapshot.trim() === "") {
    problems.push(problem("/snapshot", "citation-quality.snapshot", "Supply a non-empty snapshot id."));
  }
  if (!isStringList(input.public)) {
    problems.push(problem("/public", "citation-quality.type", "Supply `public` as a list of answer ids."));
  }
  if (!Array.isArray(input.blocks)) {
    problems.push(problem("/blocks", "citation-quality.type", "Supply `blocks` as a list of block objects."));
  }
  if (!Array.isArray(input.answers)) {
    problems.push(problem("/answers", "citation-quality.type", "Supply `answers` as a list of answer objects."));
  }
  return problems;
}

/** Validates every block's id, snapshot, source, and text, and detects a repeated id. */
function blockProblems(blocks: readonly CitationQualityBlockInput[]): readonly CitationQualityProblem[] {
  const problems: CitationQualityProblem[] = [];
  const seen = new Set<string>();
  blocks.forEach((value, index) => {
    const path = `/blocks/${index}`;
    if (!isRecord(value)) {
      problems.push(problem(path, "citation-quality.block", "Write every block as an object with id, snapshot, source, and text."));
      return;
    }
    const source = validSpan(value.source) ? value.source : undefined;
    if (typeof value.id !== "string" || value.id.trim() === "") {
      problems.push(problem(`${path}/id`, "citation-quality.block", "Give the block a non-empty id.", source));
    }
    if (typeof value.snapshot !== "string" || value.snapshot.trim() === "") {
      problems.push(problem(`${path}/snapshot`, "citation-quality.block", "Name the snapshot the block text was read at.", source));
    }
    if (typeof value.text !== "string") {
      problems.push(problem(`${path}/text`, "citation-quality.block", "Write the block text as a string.", source));
    }
    if (source === undefined) {
      problems.push(problem(`${path}/source`, "citation-quality.source", "Write the block source as a repository-relative position with 1-based inclusive lines and columns."));
    }
    if (typeof value.id === "string" && value.id.trim() !== "") {
      if (seen.has(value.id)) {
        problems.push(problem(`${path}/id`, "citation-quality.duplicate-block", `Remove the second block with id ${value.id}.`, source));
      } else {
        seen.add(value.id);
      }
    }
  });
  return problems;
}

/** Validates one citation's block id and quote, which both have to name something to resolve. */
function citationProblems(citations: readonly CitationQualityCitationInput[], path: string): readonly CitationQualityProblem[] {
  const problems: CitationQualityProblem[] = [];
  citations.forEach((value, index) => {
    const at = `${path}/citations/${index}`;
    if (!isRecord(value)) {
      problems.push(problem(at, "citation-quality.citation", "Write every citation as an object with block and quote."));
      return;
    }
    if (typeof value.block !== "string" || value.block.trim() === "") {
      problems.push(problem(`${at}/block`, "citation-quality.citation", "Name the block the claim cites."));
    }
    if (typeof value.quote !== "string" || value.quote.trim() === "") {
      problems.push(problem(`${at}/quote`, "citation-quality.citation", "Quote a non-empty excerpt of the block text."));
    }
  });
  return problems;
}

/** Validates one answer's claims, their sources, citations, and stated unknowns. */
function claimProblems(claims: readonly CitationQualityClaimInput[], answerPath: string): readonly CitationQualityProblem[] {
  const problems: CitationQualityProblem[] = [];
  const seen = new Set<string>();
  claims.forEach((value, index) => {
    const path = `${answerPath}/claims/${index}`;
    if (!isRecord(value)) {
      problems.push(problem(path, "citation-quality.claim", "Write every claim as an object with id, text, source, and citations."));
      return;
    }
    const source = validSpan(value.source) ? value.source : undefined;
    if (typeof value.id !== "string" || value.id.trim() === "") {
      problems.push(problem(`${path}/id`, "citation-quality.claim", "Give the claim a non-empty id.", source));
    }
    if (typeof value.text !== "string" || value.text.trim() === "") {
      problems.push(problem(`${path}/text`, "citation-quality.claim", "Write the claimed sentence as non-empty text.", source));
    }
    if (source === undefined) {
      problems.push(problem(`${path}/source`, "citation-quality.source", "Write the claim source as a repository-relative position with 1-based inclusive lines and columns."));
    }
    let citationCount = 0;
    if (!Array.isArray(value.citations)) {
      problems.push(problem(`${path}/citations`, "citation-quality.claim", "Supply `citations` as a list, empty when the claim cites nothing.", source));
    } else {
      citationCount = value.citations.length;
      problems.push(...citationProblems(value.citations, path));
    }
    if (value.unknown !== undefined) {
      if (typeof value.unknown !== "string" || value.unknown.trim() === "") {
        problems.push(problem(`${path}/unknown`, "citation-quality.unknown", "Write the unknown as a non-empty sentence, or remove it.", source));
      } else if (citationCount > 0) {
        problems.push(problem(`${path}/unknown`, "citation-quality.unknown", "Remove the citations or the unknown; a claim cites evidence or states what it does not know.", source));
      }
    }
    if (typeof value.id === "string" && value.id.trim() !== "") {
      if (seen.has(value.id)) {
        problems.push(problem(`${path}/id`, "citation-quality.duplicate-claim", `Remove the second claim with id ${value.id}.`, source));
      } else {
        seen.add(value.id);
      }
    }
  });
  return problems;
}

/** Validates every answer's id, question, and claims, and detects a repeated answer id. */
function answerProblems(answers: readonly CitationQualityAnswerInput[]): readonly CitationQualityProblem[] {
  const problems: CitationQualityProblem[] = [];
  const seen = new Set<string>();
  answers.forEach((value, index) => {
    const path = `/answers/${index}`;
    if (!isRecord(value)) {
      problems.push(problem(path, "citation-quality.answer", "Write every answer as an object with id, question, and claims."));
      return;
    }
    const claims = Array.isArray(value.claims) ? value.claims : [];
    const firstSource = claims.length > 0 && isRecord(claims[0]) && validSpan(claims[0].source) ? claims[0].source : undefined;
    if (typeof value.id !== "string" || value.id.trim() === "") {
      problems.push(problem(`${path}/id`, "citation-quality.answer", "Give the answer a non-empty id.", firstSource));
    }
    if (typeof value.question !== "string" || value.question.trim() === "") {
      problems.push(problem(`${path}/question`, "citation-quality.answer", "Write the question the answer responds to.", firstSource));
    }
    if (!Array.isArray(value.claims)) {
      problems.push(problem(`${path}/claims`, "citation-quality.answer", "Supply `claims` as a list.", firstSource));
    } else {
      problems.push(...claimProblems(value.claims, path));
    }
    if (typeof value.id === "string" && value.id.trim() !== "") {
      if (seen.has(value.id)) {
        problems.push(problem(`${path}/id`, "citation-quality.duplicate-answer", `Remove the second answer with id ${value.id}.`, firstSource));
      } else {
        seen.add(value.id);
      }
    }
  });
  return problems;
}

/** Validates the public selection against the answers that exist. */
function publicProblems(answers: readonly CitationQualityAnswerInput[], ids: readonly string[]): readonly CitationQualityProblem[] {
  const problems: CitationQualityProblem[] = [];
  const known = new Set(answers.filter((answer) => isRecord(answer) && typeof answer.id === "string").map((answer) => answer.id));
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (!known.has(id)) {
      problems.push(problem(`/public/${index}`, "citation-quality.unknown-public", `Name an answer id the input declares, or remove ${id} from public.`));
    } else if (seen.has(id)) {
      problems.push(problem(`/public/${index}`, "citation-quality.duplicate-public", `Remove the repeated public answer id ${id}.`));
    }
    seen.add(id);
  });
  return problems;
}

/** Every problem, in path then code then message order so a reversed input gives the same list. */
function ordered(problems: readonly CitationQualityProblem[]): readonly CitationQualityProblem[] {
  return [...problems].sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message));
}

/** One citation with the state and resolution the block evidence gives it. */
function citationOf(
  citation: CitationQualityCitationInput,
  blocks: ReadonlyMap<string, { readonly snapshot: string; readonly text: string }>,
  snapshot: string,
): CitationQualityCitation {
  const block = blocks.get(citation.block);
  if (block === undefined) {
    return {
      block: citation.block,
      quote: citation.quote,
      state: "missing",
      resolved: false,
      reason: `No block with id "${citation.block}" is declared.`,
    };
  }
  const state: CitationQualityCitationState = block.snapshot === snapshot ? "verified" : "stale";
  if (state === "stale") {
    return {
      block: citation.block,
      quote: citation.quote,
      state,
      resolved: false,
      reason: `The block was recorded at snapshot "${block.snapshot}", not "${snapshot}".`,
    };
  }
  const resolved = block.text.includes(citation.quote);
  return {
    block: citation.block,
    quote: citation.quote,
    state,
    resolved,
    reason: resolved
      ? `The quote occurs in block "${citation.block}".`
      : `The quote does not occur in block "${citation.block}".`,
  };
}

/** The status a claim's citations and explicit unknown produce; one bad citation rejects the claim. */
function statusOf(citations: readonly CitationQualityCitation[], unknown: string | undefined): CitationQualityClaimStatus {
  if (unknown !== undefined) return "unknown";
  if (citations.length === 0) return "uncited";
  return citations.every((citation) => citation.resolved) ? "supported" : "invalid";
}

/** The counts of one claim status list. */
function countsOf(statuses: readonly CitationQualityClaimStatus[]): CitationQualityClaimCounts {
  return {
    supported: statuses.filter((status) => status === "supported").length,
    uncited: statuses.filter((status) => status === "uncited").length,
    unknown: statuses.filter((status) => status === "unknown").length,
    invalid: statuses.filter((status) => status === "invalid").length,
  };
}

/** Supported claims over every claim, with the percentage rounded to the nearest whole number. */
function scoreOf(statuses: readonly CitationQualityClaimStatus[]): CitationQualityScore {
  const supported = statuses.filter((status) => status === "supported").length;
  const claims = statuses.length;
  return { supported, claims, percent: claims === 0 ? 0 : Math.round((supported * 100) / claims) };
}

/** Every public claim with its citations, status, and source, sorted by claim id. */
function claimsOf(answer: CitationQualityAnswerInput, blocks: ReadonlyMap<string, { readonly snapshot: string; readonly text: string }>, snapshot: string): CitationQualityClaim[] {
  return [...answer.claims]
    .sort((a, b) => byCodePoint(a.id, b.id))
    .map((claim) => {
      const citations = [...claim.citations]
        .map((citation) => citationOf(citation, blocks, snapshot))
        .sort((a, b) => byCodePoint(a.block, b.block) || byCodePoint(a.quote, b.quote));
      return {
        id: claim.id,
        text: claim.text,
        source: claim.source,
        status: statusOf(citations, claim.unknown),
        citations,
        ...(claim.unknown === undefined ? {} : { unknown: claim.unknown }),
      };
    });
}

/**
 * Builds the public report. Every shape problem is reported before a report exists; a stale or missing citation is a
 * claim status, not a refusal, so the reader sees why the plausible answer failed without hiding the answers around it.
 */
export function createCitationQualityReport(input: CitationQualityInput): CitationQualityResult {
  const top = topProblems(input);
  if (top.length > 0) return { problems: ordered(top) };

  const blockIssues = blockProblems(input.blocks);
  if (blockIssues.length > 0) return { problems: ordered(blockIssues) };
  const answerIssues = answerProblems(input.answers);
  const problems = ordered([...answerIssues, ...publicProblems(input.answers, input.public)]);
  if (problems.length > 0) return { problems };

  const publicIds = new Set(input.public);
  const publicAnswers = input.answers.filter((answer) => publicIds.has(answer.id));
  const blocks = new Map(input.blocks.map((block) => [block.id, { snapshot: block.snapshot, text: block.text }]));

  const answers: CitationQualityAnswer[] = publicAnswers
    .map((answer) => {
      const claims = claimsOf(answer, blocks, input.snapshot);
      const statuses = claims.map((claim) => claim.status);
      return {
        id: answer.id,
        question: answer.question,
        claims,
        counts: countsOf(statuses),
        score: scoreOf(statuses),
      };
    })
    .sort((a, b) => byCodePoint(a.id, b.id));
  const statuses = answers.flatMap((answer) => answer.claims.map((claim) => claim.status));
  const withheld = input.answers.length - publicAnswers.length;

  const counts: CitationQualityCounts = {
    answers: answers.length,
    claims: statuses.length,
    ...countsOf(statuses),
    withheld,
  };
  return {
    report: {
      version: VERSION,
      format: "mizzen-citation-quality",
      snapshot: input.snapshot,
      counts,
      score: scoreOf(statuses),
      answers,
      withheld,
    },
    problems: [],
  };
}

/** The report as canonical JSON with one trailing LF; two evaluators give the same bytes. */
export function citationQualityJson(report: CitationQualityReport): string {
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
export function citationQualityHtml(report: CitationQualityReport): string {
  const counts = report.counts;
  const score = report.score;
  const lines: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Citation quality lab</title>",
    "</head>",
    "<body>",
    "<main>",
    "<h1>Citation quality lab</h1>",
    `<p class="snapshot">Snapshot <code>${escapeHtml(report.snapshot)}</code></p>`,
    `<p class="counts">Answers ${counts.answers}, claims ${counts.claims}, supported ${counts.supported}, uncited ${counts.uncited}, unknown ${counts.unknown}, invalid ${counts.invalid}, withheld ${counts.withheld}.</p>`,
    `<p class="score">Score ${score.supported}/${score.claims} claims supported (${score.percent}%).</p>`,
  ];
  if (report.answers.length === 0) lines.push('<p class="empty">No public answer is declared.</p>');
  for (const answer of report.answers) {
    lines.push(`<section class="answer" id="answer-${escapeHtml(answer.id)}">`);
    lines.push(`<h2><code>${escapeHtml(answer.id)}</code> <span class="score">${answer.score.supported}/${answer.score.claims} (${answer.score.percent}%)</span></h2>`);
    lines.push(`<p class="question">${escapeHtml(answer.question)}</p>`);
    for (const claim of answer.claims) {
      const href = `${claim.source.file}#L${claim.source.line}`;
      lines.push(`<article class="claim ${claim.status}" id="claim-${escapeHtml(answer.id)}-${escapeHtml(claim.id)}">`);
      lines.push(`<h3><code>${escapeHtml(claim.id)}</code> <span class="status">${claim.status}</span></h3>`);
      lines.push(`<p class="text">${escapeHtml(claim.text)}</p>`);
      lines.push(`<p class="source"><a href="${escapeHtml(href)}"><code>${escapeHtml(spanText(claim.source))}</code></a></p>`);
      if (claim.unknown !== undefined) lines.push(`<p class="unknown">Unknown: ${escapeHtml(claim.unknown)}</p>`);
      if (claim.citations.length > 0) {
        lines.push('<ul class="citations">');
        for (const citation of claim.citations) {
          lines.push(`<li><code>${escapeHtml(citation.block)}</code> <span class="state">${citation.state}</span>, ${citation.resolved ? "resolved" : "unresolved"}. ${escapeHtml(citation.reason)} Quote: <q>${escapeHtml(citation.quote)}</q></li>`);
        }
        lines.push("</ul>");
      }
      lines.push("</article>");
    }
    lines.push("</section>");
  }
  lines.push(`<p class="withheld">${report.withheld} answer${report.withheld === 1 ? "" : "s"} withheld from public output.</p>`);
  lines.push("</main>");
  lines.push("</body>");
  lines.push("</html>");
  return `${lines.join("\n")}\n`;
}
