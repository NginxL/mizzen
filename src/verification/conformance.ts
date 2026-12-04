/**
 * The public change conformance runner (#1605, #1610, #1613). One versioned manifest names the cases a project
 * claims; each case names a public check, a fixture, and the outcome that fixture must produce.
 *
 * The runner is deterministic and offline. It reads fixtures relative to the manifest, calls the same public
 * parsers a consumer calls, sorts the cases by id, and copies no fixture content into the report. A missing fixture
 * and a case this build cannot execute are explicit failures: neither is silently passed or omitted.
 */
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { ErrorObject } from "ajv";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import type { PortableKnowledgeBundle } from "../contracts/knowledge.ts";
import type {
  ChangeConformanceCase,
  ChangeConformanceCaseResult,
  ChangeConformanceManifest,
  ChangeConformanceProblem,
  ChangeConformanceReport,
} from "../contracts/verification.ts";
import { CHANGE_CONFORMANCE_VERSION } from "../contracts/version.ts";
import { canonicalJson } from "../data/lock.ts";
import { verifyPortableKnowledgeBundle } from "../knowledge/bundle.ts";
import { parseChangeEnvelope } from "../verified-change/envelope.ts";

// ajv is CommonJS: its default export is the class at run time, but its types name it.
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const schema = JSON.parse(
  readFileSync(new URL("../../schema/change-conformance.schema.json", import.meta.url), "utf8"),
) as object;
const validateShape = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

/** The checks version 1 runs. */
const KINDS = new Set(["envelope", "bundle"]);

/** The expectations version 1 judges. */
const EXPECTATIONS = new Set(["valid", "invalid", "tampered", "visibility-restricted", "version-mismatch"]);

/** A refusal that proves the fixture was altered after it was written. */
const TAMPER_CODES = new Set([
  "change-envelope.id",
  "change-envelope.snapshot-id",
  "knowledge-bundle.digest",
  "knowledge-bundle.content-mismatch",
]);

/** A refusal that proves the fixture speaks another version. */
const VERSION_CODES = new Set(["change-envelope.version", "knowledge-bundle.version"]);

/** What one public check observed. */
interface Checked {
  readonly problems: readonly ChangeConformanceProblem[];
  readonly bundle?: PortableKnowledgeBundle;
}

/** Compares strings by code point so every platform sorts alike. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** True for a plain JSON object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Escapes one JSON Pointer segment. */
function pointer(value: string): string {
  return value.replace(/~/gu, "~0").replace(/\//gu, "~1");
}

/** A problem at one JSON Pointer. */
function at(path: string, code: string, message: string): ChangeConformanceProblem {
  return { path, code, message };
}

/**
 * Validates and sorts a manifest. A duplicate id or a schema mismatch returns problems and no manifest, so no case
 * is run against a document whose meaning is unclear.
 */
export function parseChangeConformanceManifest(value: unknown): {
  readonly manifest?: ChangeConformanceManifest;
  readonly problems: readonly ChangeConformanceProblem[];
} {
  if (!validateShape(value)) {
    return { problems: (validateShape.errors ?? []).map(problemFromAjv) };
  }
  const manifest = value as ChangeConformanceManifest;
  const problems: ChangeConformanceProblem[] = [];
  const ids = new Set<string>();
  manifest.cases.forEach((entry, index) => {
    if (ids.has(entry.id)) {
      problems.push(at(`/cases/${index}/id`, "change-conformance.duplicate-id", `Case id "${entry.id}" is used twice; keep one case.`));
    }
    ids.add(entry.id);
  });
  if (problems.length > 0) return { problems };
  return {
    manifest: { version: 1, cases: [...manifest.cases].sort((a, b) => byCode(a.id, b.id)) },
    problems,
  };
}

/** Translates one ajv finding into a stable code, a pointer, and a sentence to act on. */
function problemFromAjv(error: ErrorObject): ChangeConformanceProblem {
  switch (error.keyword) {
    case "required": {
      const key = String(error.params.missingProperty ?? "");
      return at(`${error.instancePath}/${pointer(key)}`, "change-conformance.missing", `Missing required field \`${key}\`.`);
    }
    case "additionalProperties": {
      const key = String(error.params.additionalProperty ?? "");
      return at(`${error.instancePath}/${pointer(key)}`, "change-conformance.unknown-key", `Unknown field \`${key}\`; remove it or use a field the schema names.`);
    }
    case "const":
      return at(error.instancePath, "change-conformance.version", "Only change-conformance version 1 is supported; set `version` to 1.");
    default:
      return at(error.instancePath, "change-conformance.invalid-manifest", `\`${error.instancePath || "the manifest"}\` is invalid: ${error.message ?? error.keyword}.`);
  }
}

/** Runs one envelope fixture through the public parser. */
function checkEnvelope(value: unknown): Checked {
  const result = parseChangeEnvelope(value);
  return { problems: result.problems.map((problem) => at(problem.path, problem.code, problem.message)) };
}

/** Runs one bundle fixture through the public verifier; a malformed wrapper is an invalid fixture, not a pass. */
function checkBundle(value: unknown): Checked {
  if (!isObject(value) || !("document" in value) || !isObject(value.document)) {
    return {
      problems: [at("", "change-conformance.invalid-fixture", "A bundle fixture needs a `document` object and a `files` map from path to text.")],
    };
  }
  const files = new Map<string, string>();
  if (value.files !== undefined) {
    if (!isObject(value.files)) {
      return {
        problems: [at("/files", "change-conformance.invalid-fixture", "`files` must be a map from entry path to UTF-8 text.")],
      };
    }
    for (const [path, text] of Object.entries(value.files)) {
      if (typeof text !== "string") {
        return {
          problems: [at(`/files/${pointer(path)}`, "change-conformance.invalid-fixture", "Every entry in `files` must be UTF-8 text.")],
        };
      }
      files.set(path, text);
    }
  }
  const result = verifyPortableKnowledgeBundle(value.document, files);
  return {
    problems: result.problems.map((problem) => at(problem.path, problem.code, problem.message)),
    ...(result.bundle === undefined ? {} : { bundle: result.bundle }),
  };
}

/** True when a check's observation meets the expectation the manifest declared. */
function meetsExpectation(
  entry: ChangeConformanceCase,
  kind: string,
  checked: Checked,
): boolean {
  switch (entry.expectation) {
    case "valid":
      return checked.problems.length === 0;
    case "invalid":
      return checked.problems.length > 0;
    case "tampered":
      return checked.problems.some((problem) => TAMPER_CODES.has(problem.code));
    case "version-mismatch":
      return checked.problems.some((problem) => VERSION_CODES.has(problem.code));
    case "visibility-restricted":
      return kind === "bundle" && checked.problems.length === 0 && checked.bundle !== undefined
        && !checked.bundle.policy.public
        && checked.bundle.entries.every((item) => item.visibility === "restricted");
    default:
      return false;
  }
}

/** One case's result: missing, unexecuted, passed, or failed, never omitted. */
function resultOf(entry: ChangeConformanceCase, text: string | undefined): ChangeConformanceCaseResult {
  const common = { id: entry.id, kind: entry.kind, expectation: entry.expectation, fixture: entry.fixture };
  if (text === undefined) {
    return {
      ...common,
      status: "missing",
      codes: [],
      problems: [at("", "change-conformance.missing", `Fixture "${entry.fixture}" is not present; conformance cannot claim this case.`)],
    };
  }
  if (!KINDS.has(entry.kind) || !EXPECTATIONS.has(entry.expectation)) {
    return {
      ...common,
      status: "unexecuted",
      codes: [],
      problems: [at("", "change-conformance.unexecuted", `This build runs no "${entry.kind}" check for the "${entry.expectation}" expectation.`)],
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return {
      ...common,
      status: "failed",
      codes: [],
      problems: [at("", "change-conformance.invalid-fixture", `Fixture "${entry.fixture}" is not valid JSON.`)],
    };
  }
  const checked = entry.kind === "envelope" ? checkEnvelope(value) : checkBundle(value);
  const codes = [...new Set(checked.problems.map((problem) => problem.code))].sort(byCode);
  const holds = meetsExpectation(entry, entry.kind, checked);
  const wanted = entry.codes ?? [];
  const missing = wanted.filter((code) => !codes.includes(code));
  if (holds && missing.length === 0) {
    return { ...common, status: "passed", codes, problems: checked.problems };
  }
  const reason = holds
    ? `The fixture does not report every code this case expects (${missing.join(", ")}).`
    : `The fixture does not produce the "${entry.expectation}" outcome this case expects.`;
  return {
    ...common,
    status: "failed",
    codes,
    problems: [...checked.problems, at("", "change-conformance.mismatch", reason)],
  };
}

/** Runs one manifest against its fixture texts. A case absent from `fixtures` is reported missing. */
export function runChangeConformance(
  manifest: ChangeConformanceManifest,
  fixtures: ReadonlyMap<string, string>,
): ChangeConformanceReport {
  const cases = manifest.cases
    .map((entry) => resultOf(entry, fixtures.get(entry.fixture)))
    .sort((a, b) => byCode(a.id, b.id));
  return {
    version: CHANGE_CONFORMANCE_VERSION,
    cases,
    passed: cases.every((entry) => entry.status === "passed"),
  };
}

/** The report as canonical JSON with one trailing LF. */
export function formatChangeConformanceJson(report: ChangeConformanceReport): string {
  return `${canonicalJson(report)}\n`;
}

/** The report as a Markdown header and one table row per case, sorted by id. */
export function formatChangeConformanceMarkdown(report: ChangeConformanceReport): string {
  const lines = [
    "# Change conformance",
    "",
    `Version: ${report.version}`,
    `Result: ${report.passed ? "pass" : "fail"}`,
    "",
    "| Case | Kind | Expectation | Status | Codes |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const entry of report.cases) {
    lines.push(`| ${entry.id} | ${entry.kind} | ${entry.expectation} | ${entry.status} | ${entry.codes.length === 0 ? "-" : entry.codes.join(", ")} |`);
  }
  return `${lines.join("\n")}\n`;
}

/** What the `mizzen conformance` command prints to. */
export interface ChangeConformanceIo {
  readonly write: (text: string) => void;
  readonly error: (message: string) => void;
}

/** The parsed `mizzen conformance` options. */
export interface ChangeConformanceOptions {
  readonly manifest: string;
  readonly format: "markdown" | "json";
}

/**
 * `mizzen conformance <manifest>`: read the manifest and every fixture, run the cases, and print Markdown or JSON.
 * Exit 0 only when every case passed; 1 when one failed, was missing, or was unexecuted; 2 for an unusable manifest.
 */
export async function conformanceCommand(options: ChangeConformanceOptions, io: ChangeConformanceIo): Promise<number> {
  const manifestPath = resolve(options.manifest);
  let text: string;
  try {
    text = await readFile(manifestPath, "utf8");
  } catch (error) {
    io.error(`mizzen: cannot read conformance manifest "${options.manifest}": ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    io.error(`mizzen: conformance manifest "${options.manifest}" is not valid JSON`);
    return 2;
  }
  const parsed = parseChangeConformanceManifest(value);
  if (parsed.manifest === undefined) {
    for (const problem of parsed.problems) io.error(`mizzen: ${problem.path || "/"}: ${problem.message} (${problem.code})`);
    return 2;
  }
  const root = dirname(manifestPath);
  const fixtures = new Map<string, string>();
  for (const entry of parsed.manifest.cases) {
    try {
      fixtures.set(entry.fixture, await readFile(join(root, entry.fixture), "utf8"));
    } catch {
      // A missing fixture stays absent from the map; the runner reports it as a failed case.
    }
  }
  const report = runChangeConformance(parsed.manifest, fixtures);
  io.write(options.format === "json" ? formatChangeConformanceJson(report) : formatChangeConformanceMarkdown(report));
  return report.passed ? 0 : 1;
}
