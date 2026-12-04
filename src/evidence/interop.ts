/**
 * Read a SARIF 2.1.0, JUnit XML, or LCOV coverage report offline and normalize every result to evidence bound to the
 * report's source and snapshot. The reader parses text and nothing else: it starts no tool, reads no clock, and
 * reaches no network. A malformed report, an unsupported version, an unresolved source, or another snapshot is
 * `invalid`; a report with no result is `missing`; only a fully read report whose every result is verified is
 * `verified`.
 */
import { parseXml, XmlDocumentType, XmlElement, XmlError } from "@rgrove/parse-xml";
import { canonicalJson } from "../data/canonical.ts";
import { EVIDENCE_REPORT_INTEROP_VERSION } from "../contracts/version.ts";
import type { EvidenceObservation, EvidenceSnapshotBinding, EvidenceSource, EvidenceState } from "../contracts/evidence.ts";
import type {
  EvidenceReport,
  EvidenceReportFormat,
  EvidenceReportInput,
  EvidenceReportProblem,
  EvidenceReportReason,
  EvidenceReportRecord,
} from "../contracts/evidence-report.ts";
import type { SourcePos } from "../contracts/source.ts";

/** One result before its id and source are attached. */
interface Draft {
  readonly key: string;
  readonly status: EvidenceState;
  readonly reason: EvidenceReportReason;
  readonly location?: EvidenceReportRecord["location"];
  readonly observation?: EvidenceObservation;
}

/** What one format reader produced. */
interface Parsed {
  readonly drafts: readonly Draft[];
  readonly problems: readonly EvidenceReportProblem[];
}

/** An LCOV file record while its lines are read. */
interface CoverageFile {
  readonly path: string;
  readonly line: number;
  found: number;
  hit: number;
  declaredFound?: number;
  declaredHit?: number;
}

/** Compares strings by code point, never by locale. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** True for a JSON object and false for an array or null. */
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-empty string, or `undefined`. */
function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** A positive whole number, or `undefined`. */
function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** A report source is resolved only through an HTTPS origin without credentials. */
function httpsOrigin(origin: string): boolean {
  const url = URL.parse(origin);
  return url !== null && url.protocol === "https:" && url.username === "" && url.password === "";
}

/** The position of one character offset in a text, with a one-character span. */
function posAt(file: string, source: string, index: number): SourcePos {
  const offset = Math.max(0, Math.min(index, source.length));
  const line = source.slice(0, offset).split("\n").length;
  const column = offset - source.lastIndexOf("\n", offset - 1);
  return { file, line, column, endLine: line, endColumn: column };
}

/** The span of one whole report line, for a line-oriented diagnostic. */
function linePos(file: string, line: string, number: number): SourcePos {
  return { file, line: number, column: 1, endLine: number, endColumn: Math.max(1, line.length) };
}

/** The first line of a parser message, so a multi-line excerpt never reaches a report. */
function firstLine(message: string): string {
  return message.split("\n")[0] ?? message;
}

/** The position a JSON parser named, either as line and column or as a character offset. */
function jsonPos(file: string, source: string, message: string): SourcePos | undefined {
  const located = /line (\d+) column (\d+)/.exec(message);
  if (located !== null) {
    const line = Number(located[1]);
    const column = Number(located[2]);
    return { file, line, column, endLine: line, endColumn: column };
  }
  const offset = /at position (\d+)/.exec(message);
  return offset === null ? undefined : posAt(file, source, Number(offset[1]));
}

/** Compares problems by position, then code, then message. A missing position sorts first. */
function comparePos(a: SourcePos | undefined, b: SourcePos | undefined): number {
  if (a === undefined || b === undefined) return a === b ? 0 : a === undefined ? -1 : 1;
  return byCode(a.file, b.file) || a.line - b.line || a.column - b.column || a.endLine - b.endLine || a.endColumn - b.endColumn;
}

/** A read that stopped at one report fault. */
function fault(code: EvidenceReportProblem["code"], message: string, pos?: SourcePos): Parsed {
  return { drafts: [], problems: [{ code, severity: "error", message, ...(pos === undefined ? {} : { pos }) }] };
}

/** A record that could not be verified, with the reason that kept it so. */
function unreadable(message: string, pos?: SourcePos): Parsed {
  return fault("evidence-report.unreadable", message, pos);
}

/** The standard verified reason. */
function verified(message: string): EvidenceReportReason {
  return { code: "evidence-report.verified", message };
}

/** Reads one report and binds every result to its source and snapshot. */
export function readEvidenceReport(input: EvidenceReportInput): EvidenceReport {
  if (input.id.trim() === "" || input.snapshot.trim() === "" || input.expectedSnapshot.trim() === "") {
    throw new Error("An evidence report needs a non-empty id, snapshot, and expected snapshot.");
  }
  const snapshot: EvidenceSnapshotBinding = {
    id: input.snapshot,
    expected: input.expectedSnapshot,
    matches: input.snapshot === input.expectedSnapshot,
  };
  if (!httpsOrigin(input.source.origin)) {
    return refused(input, snapshot, "evidence-report.unresolved-source", "The report source needs an HTTPS origin without credentials.");
  }
  if (!snapshot.matches) {
    return refused(
      input,
      snapshot,
      "evidence-report.snapshot-mismatch",
      `The report names snapshot "${input.snapshot}", not "${input.expectedSnapshot}".`,
    );
  }
  const parsed = input.format === "sarif"
    ? readSarif(input)
    : input.format === "junit"
      ? readJunit(input)
      : readCoverage(input);
  return assemble(input, snapshot, parsed);
}

/** A report that cannot be read at all: invalid, with no fabricated records. */
function refused(
  input: EvidenceReportInput,
  snapshot: EvidenceSnapshotBinding,
  code: EvidenceReportProblem["code"],
  message: string,
): EvidenceReport {
  return {
    version: EVIDENCE_REPORT_INTEROP_VERSION,
    format: input.format,
    id: input.id,
    snapshot,
    status: "invalid",
    reason: { code, message },
    records: [],
    problems: [{ code, severity: "error", message }],
  };
}

/** Attaches the report's source and snapshot to every draft, assigns sorted ids, and summarizes the result. */
function assemble(input: EvidenceReportInput, snapshot: EvidenceSnapshotBinding, parsed: Parsed): EvidenceReport {
  const drafts = [...parsed.drafts].sort((a, b) => byCode(a.key, b.key) || byCode(canonicalJson(a), canonicalJson(b)));
  const seen = new Map<string, number>();
  const records = drafts.map((draft): EvidenceReportRecord => {
    const base = `${input.id}#${draft.key}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return {
      id: count === 1 ? base : `${base}~${count}`,
      status: draft.status,
      reason: draft.reason,
      source: input.source,
      snapshot,
      ...(draft.location === undefined ? {} : { location: draft.location }),
      ...(draft.observation === undefined ? {} : { observation: draft.observation }),
    };
  }).sort((a, b) => byCode(a.id, b.id));
  const problems = [...parsed.problems].sort((a, b) =>
    comparePos(a.pos, b.pos) || byCode(a.code, b.code) || byCode(a.message, b.message));
  const summary = summaryOf(records, problems);
  return {
    version: EVIDENCE_REPORT_INTEROP_VERSION,
    format: input.format,
    id: input.id,
    snapshot,
    status: summary.status,
    reason: summary.reason,
    records,
    problems,
  };
}

/** The conservative whole-report status: one fault or failed result is never hidden by verified ones. */
function summaryOf(
  records: readonly EvidenceReportRecord[],
  problems: readonly EvidenceReportProblem[],
): { readonly status: EvidenceState; readonly reason: EvidenceReportReason } {
  const problem = problems[0];
  if (problem !== undefined) return { status: "invalid", reason: { code: problem.code, message: problem.message } };
  if (records.length === 0) {
    return { status: "missing", reason: { code: "evidence-report.empty", message: "The report records no result." } };
  }
  const failed = records.find((record) => record.status === "invalid");
  if (failed !== undefined) return { status: "invalid", reason: failed.reason };
  const unknown = records.find((record) => record.status === "unknown");
  if (unknown !== undefined) return { status: "unknown", reason: unknown.reason };
  return { status: "verified", reason: verified("Every result was read and settles the report.") };
}

/** Reads a SARIF 2.1.0 log: one record per result, and one pass for a run that reported none. */
function readSarif(input: EvidenceReportInput): Parsed {
  const file = input.path ?? input.id;
  let value: unknown;
  try {
    value = JSON.parse(input.text);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The report is not valid JSON.";
    return unreadable(`The SARIF report is not valid JSON: ${firstLine(message)}`, jsonPos(file, input.text, message));
  }
  if (!object(value)) return unreadable("A SARIF report needs a JSON object.");
  if (value.version !== "2.1.0") {
    return fault(
      "evidence-report.unsupported-version",
      `The report declares SARIF version ${JSON.stringify(value.version)}; only 2.1.0 is read.`,
    );
  }
  const runs = value.runs;
  if (!Array.isArray(runs)) return unreadable("A SARIF report needs a runs array.");
  const drafts: Draft[] = [];
  for (const [runIndex, run] of runs.entries()) {
    if (!object(run)) return unreadable("Every SARIF run needs an object.");
    const results = run.results;
    if (results !== undefined && !Array.isArray(results)) return unreadable("SARIF results must be an array.");
    const driver = object(run.tool) && object(run.tool.driver) ? run.tool.driver : undefined;
    const tool = driver === undefined ? "sarif" : text(driver.name) ?? "sarif";
    if (results === undefined || results.length === 0) {
      drafts.push({
        key: `${tool}@run${runIndex}:clean`,
        status: "verified",
        reason: verified("The run reported no result."),
        observation: { outcome: "passed" },
      });
      continue;
    }
    for (const result of results) {
      if (!object(result)) return unreadable("Every SARIF result needs an object.");
      const level = result.level === undefined ? "warning" : result.level;
      if (level !== "none" && level !== "note" && level !== "warning" && level !== "error") {
        return unreadable(`SARIF level ${JSON.stringify(level)} is not one of none, note, warning, error.`);
      }
      const rule = text(result.ruleId) ?? "result";
      const location = sarifLocation(result);
      const key = `${tool}@run${runIndex}:${rule}@${location?.path ?? ""}:${location?.line ?? 0}:${location?.column ?? 0}`;
      if (level === "error") {
        drafts.push({
          key,
          status: "invalid",
          reason: { code: "evidence-report.failed", message: "The result records an error." },
          ...(location === undefined ? {} : { location }),
          observation: { outcome: "failed" },
        });
      } else {
        drafts.push({
          key,
          status: "unknown",
          reason: { code: "evidence-report.unsettled", message: `The result is a ${level} finding, not a pass.` },
          ...(location === undefined ? {} : { location }),
        });
      }
    }
  }
  return { drafts, problems: [] };
}

/** The first physical location a SARIF result names, when it names one. */
function sarifLocation(result: Record<string, unknown>): EvidenceReportRecord["location"] {
  const locations = result.locations;
  if (!Array.isArray(locations) || locations.length === 0) return undefined;
  const first = locations[0];
  if (!object(first) || !object(first.physicalLocation)) return undefined;
  const physical = first.physicalLocation;
  const path = object(physical.artifactLocation) ? text(physical.artifactLocation.uri) : undefined;
  const region = object(physical.region) ? physical.region : undefined;
  if (path === undefined) return undefined;
  const line = region === undefined ? undefined : positive(region.startLine);
  const column = region === undefined ? undefined : positive(region.startColumn);
  return { path, ...(line === undefined ? {} : { line }), ...(column === undefined ? {} : { column }) };
}

/** Reads JUnit XML: one record per testcase, `failed`, `skipped`, or `passed`. */
function readJunit(input: EvidenceReportInput): Parsed {
  const file = input.path ?? input.id;
  let document: ReturnType<typeof parseXml>;
  try {
    document = parseXml(input.text, { preserveDocumentType: true, rejectAttributeListDeclarations: true });
  } catch (error) {
    const message = error instanceof Error ? firstLine(error.message) : "The report is not valid XML.";
    const pos = error instanceof XmlError
      ? { file, line: error.line, column: error.column, endLine: error.line, endColumn: error.column }
      : undefined;
    return unreadable(`The JUnit report is not valid XML: ${message}`, pos);
  }
  if (document.children.some((node) => node instanceof XmlDocumentType)) {
    return unreadable("JUnit reports must omit the document type declaration.", posAt(file, input.text, 0));
  }
  const root = document.root;
  if (root === null || (root.name !== "testsuite" && root.name !== "testsuites")) {
    return unreadable("JUnit reports must have a testsuite or testsuites root.", posAt(file, input.text, 0));
  }
  const drafts: Draft[] = [];
  const visit = (node: XmlElement): Parsed | undefined => {
    for (const child of node.children) {
      if (!(child instanceof XmlElement)) continue;
      if (child.name === "testsuite") {
        const failed = visit(child);
        if (failed !== undefined) return failed;
      } else if (child.name === "testcase") {
        if (node.name !== "testsuite") return unreadable("JUnit testcase must be inside a testsuite.");
        const name = text(child.attributes.name);
        if (name === undefined) return unreadable("Every JUnit testcase needs a name.");
        const classname = text(child.attributes.classname);
        const filePath = text(child.attributes.file);
        const line = positive(Number(child.attributes.line));
        const tags = new Set(child.children.filter((item) => item instanceof XmlElement).map((item) => item.name));
        const location = filePath === undefined ? undefined : { path: filePath, ...(line === undefined ? {} : { line }) };
        if (tags.has("failure") || tags.has("error")) {
          drafts.push({
            key: classname === undefined ? name : `${classname}.${name}`,
            status: "invalid",
            reason: { code: "evidence-report.failed", message: "The testcase records a failure." },
            ...(location === undefined ? {} : { location }),
            observation: { outcome: "failed" },
          });
        } else if (tags.has("skipped")) {
          drafts.push({
            key: classname === undefined ? name : `${classname}.${name}`,
            status: "unknown",
            reason: { code: "evidence-report.skipped", message: "The testcase was skipped; skipped is not a pass." },
            ...(location === undefined ? {} : { location }),
            observation: { outcome: "skipped" },
          });
        } else {
          drafts.push({
            key: classname === undefined ? name : `${classname}.${name}`,
            status: "verified",
            reason: verified("The testcase passed."),
            ...(location === undefined ? {} : { location }),
            observation: { outcome: "passed" },
          });
        }
      }
    }
    return undefined;
  };
  const failed = visit(root);
  return failed ?? { drafts, problems: [] };
}

/** Reads an LCOV tracefile: one line-coverage record per source file. */
function readCoverage(input: EvidenceReportInput): Parsed {
  const file = input.path ?? input.id;
  const lines = input.text.split("\n");
  const drafts: Draft[] = [];
  let current: CoverageFile | undefined;
  const malformed = (number: number, message: string): Parsed =>
    unreadable(`The coverage report is not valid LCOV: ${message}`, linePos(file, lines[number - 1] ?? "", number));
  for (const [offset, raw] of lines.entries()) {
    const number = offset + 1;
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.trim() === "") continue;
    if (line.startsWith("SF:")) {
      if (current !== undefined) return malformed(number, "a file record starts before end_of_record.");
      const path = line.slice(3).trim();
      if (path === "") return malformed(number, "a file record needs a path.");
      current = { path, line: number, found: 0, hit: 0 };
      continue;
    }
    if (line.startsWith("DA:")) {
      if (current === undefined) return malformed(number, "a line record appears outside a file record.");
      const [at, hits, ...rest] = line.slice(3).split(",");
      const atLine = Number(at);
      const hitCount = Number(hits);
      if (rest.length > 1 || !Number.isInteger(atLine) || atLine <= 0 || !Number.isInteger(hitCount) || hitCount < 0) {
        return malformed(number, "a line record needs a positive line and non-negative hits.");
      }
      current.found += 1;
      if (hitCount > 0) current.hit += 1;
      continue;
    }
    if (line.startsWith("LF:") || line.startsWith("LH:")) {
      if (current === undefined) return malformed(number, "a line count appears outside a file record.");
      const value = Number(line.slice(3));
      if (!Number.isInteger(value) || value < 0) return malformed(number, "a line count must be a non-negative whole number.");
      if (line.startsWith("LF:")) current.declaredFound = value;
      else current.declaredHit = value;
      continue;
    }
    if (line === "end_of_record") {
      if (current === undefined) return malformed(number, "end_of_record appears before a file record.");
      const found = current.declaredFound ?? current.found;
      const hit = current.declaredHit ?? current.hit;
      if (hit > found) return malformed(current.line, `line hits ${hit} exceed lines found ${found}.`);
      drafts.push(coverageDraft(current.path, found, hit));
      current = undefined;
      continue;
    }
    // Other LCOV fields (TN, FN, FNDA, BRDA, BRF, BRH, FNF, FNH) do not change the line summary.
  }
  if (current !== undefined) {
    return malformed(current.line, `the file record for "${current.path}" has no end_of_record.`);
  }
  return { drafts, problems: [] };
}

/** One coverage file as evidence: a percentage, or `unknown` when it has no countable line. */
function coverageDraft(path: string, found: number, hit: number): Draft {
  if (found === 0) {
    return {
      key: path,
      status: "unknown",
      reason: { code: "evidence-report.no-value", message: "The file records no countable line." },
      location: { path },
    };
  }
  return {
    key: path,
    status: "verified",
    reason: verified(`${hit} of ${found} lines are covered.`),
    location: { path },
    observation: { metric: "coverage.lines", unit: "percent", value: Math.round((hit / found) * 10_000) / 100 },
  };
}
