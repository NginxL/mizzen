/**
 * The Public Reproducibility Comparison (#1662): one canonical JSON document and HTML page over two isolated builds.
 *
 * A build record is read exactly as the build wrote it: locked input digests, the effective config digest, the tool
 * and environment values, and every output digest. Two records are `reproduced` only when every locked input, the
 * config, the tools, and every output digest agree, so two different bytes are never called reproduced. The first
 * divergence is attributed to its category and path, and an environment-only difference stays visible without turning
 * identical bytes into a failure.
 *
 * Only input and output paths named in `public` appear; any other differing path is counted as withheld. The output
 * has no timestamp, host name, network read, or absolute path.
 *
 * Building is synchronous and reads no file, network, clock, or environment.
 */
import type { BuildReport } from "./manifest.ts";
import type {
  ReproducibilityBuild,
  ReproducibilityBuildReceipt,
  ReproducibilityCategory,
  ReproducibilityComparison,
  ReproducibilityComparisonInput,
  ReproducibilityComparisonResult,
  ReproducibilityDifference,
  ReproducibilityProblem,
  ReproducibilityVerdict,
} from "../contracts/reproducibility.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";

/** The only input version this release reads. */
const VERSION = 1;

/** The keys version 1 names; anything else is refused instead of guessed. */
const INPUT_KEYS = ["version", "builds", "public"] as const;

/** The categories in the order a report names them. */
const CATEGORIES: readonly ReproducibilityCategory[] = ["inputs", "config", "tools", "environment", "outputs"];

/** A digest is 64 lowercase hexadecimal characters. */
const DIGEST = /^[0-9a-f]{64}$/;

/** An object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An object whose every own value is a string. */
function isStringMap(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

/** A list of strings. */
function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/** A repository-relative path: no leading slash, no backslash, no empty, `.` or `..` segment. */
function relativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Sorts by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One problem, with a JSON Pointer and a sentence that says what to write instead. */
function problem(path: string, code: string, message: string): ReproducibilityProblem {
  return { path, code, message };
}

/** Every difference, ordered by category then path so a reversed input gives the same report. */
function ordered(differences: readonly ReproducibilityDifference[]): ReproducibilityDifference[] {
  const rank = (category: ReproducibilityCategory): number => CATEGORIES.indexOf(category);
  return [...differences].sort((a, b) => rank(a.category) - rank(b.category) || byCodePoint(a.path, b.path) || byCodePoint(a.before ?? "", b.before ?? ""));
}

/** Adds a difference when the two values differ. */
function valueDifference(out: ReproducibilityDifference[], category: ReproducibilityCategory, path: string, before: unknown, after: unknown): void {
  if (before === after) return;
  out.push({
    category,
    path,
    ...(typeof before === "string" ? { before } : {}),
    ...(typeof after === "string" ? { after } : {}),
  });
}

/** Compares two digest maps, naming every added, removed, and changed path. */
function fileDifferences(out: ReproducibilityDifference[], category: ReproducibilityCategory, before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): void {
  for (const path of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort(byCodePoint)) {
    valueDifference(out, category, path, before[path], after[path]);
  }
}

/** Compares two build records into their attributed differences. */
export function compareReproducibilityBuilds(before: ReproducibilityBuild, after: ReproducibilityBuild): ReproducibilityDifference[] {
  const differences: ReproducibilityDifference[] = [];
  fileDifferences(differences, "inputs", before.inputs.locks, after.inputs.locks);
  fileDifferences(differences, "inputs", before.inputs.data, after.inputs.data);
  fileDifferences(differences, "inputs", before.inputs.content, after.inputs.content);

  valueDifference(differences, "config", "sha256", before.config.sha256, after.config.sha256);
  valueDifference(differences, "config", "referenceDate", before.config.referenceDate, after.config.referenceDate);

  valueDifference(differences, "tools", "mizzen", before.tools.mizzen, after.tools.mizzen);
  valueDifference(differences, "tools", "node", before.tools.node, after.tools.node);
  valueDifference(differences, "tools", "theme.name", before.tools.theme.name, after.tools.theme.name);
  valueDifference(differences, "tools", "theme.version", before.tools.theme.version, after.tools.theme.version);

  valueDifference(differences, "environment", "timezone", before.environment.timezone, after.environment.timezone);
  valueDifference(differences, "environment", "locale", before.environment.locale, after.environment.locale);
  valueDifference(differences, "environment", "lang", before.environment.lang, after.environment.lang);
  valueDifference(differences, "environment", "sourceDateEpoch", before.environment.sourceDateEpoch, after.environment.sourceDateEpoch);

  valueDifference(differences, "outputs", "hash", before.outputs.hash, after.outputs.hash);
  fileDifferences(differences, "outputs", before.outputs.files, after.outputs.files);
  return ordered(differences);
}

/** Reads one `BuildReport` into the public build record, so a caller never re-derives what the build wrote. */
export function reproducibilityBuildOf(report: BuildReport, id: string): ReproducibilityBuild {
  return {
    id,
    inputs: { locks: report.inputs.locks, data: report.inputs.data, content: report.inputs.content },
    config: {
      sha256: report.config.sha256,
      ...(report.config.referenceDate === undefined ? {} : { referenceDate: report.config.referenceDate }),
    },
    tools: report.tools,
    environment: report.environment,
    outputs: report.outputs,
  };
}

/** True when a path may be named in a public artifact. A field value, such as `timezone` or `outputs.hash`, is always public. */
function publishable(difference: ReproducibilityDifference, publicPaths: ReadonlySet<string>): boolean {
  if (difference.category === "inputs") return publicPaths.has(difference.path);
  if (difference.category === "outputs") return difference.path === "hash" || publicPaths.has(difference.path);
  return true;
}

/** Validates the top-level shape before any build is read. */
function topProblems(input: ReproducibilityComparisonInput): readonly ReproducibilityProblem[] {
  if (!isRecord(input)) return [problem("", "reproducibility-comparison.version", "Supply an object with version 1.")];
  const problems: ReproducibilityProblem[] = [];
  if (input.version !== VERSION) {
    problems.push(problem("", "reproducibility-comparison.version", "Set version to 1; this release reads no other version."));
  }
  for (const key of Object.keys(input)) {
    if (!(INPUT_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/${key}`, "reproducibility-comparison.unknown-key", `Remove /${key}; version 1 does not name that field.`));
    }
  }
  if (!Array.isArray(input.builds)) {
    problems.push(problem("/builds", "reproducibility-comparison.type", "Supply `builds` as a list of two build records."));
  }
  if (!isStringList(input.public)) {
    problems.push(problem("/public", "reproducibility-comparison.type", "Supply `public` as a list of input and output paths."));
  }
  return problems;
}

/** Validates one build record and every digest and path it records. */
function buildProblems(value: unknown, index: number): readonly ReproducibilityProblem[] {
  const path = `/builds/${index}`;
  if (!isRecord(value)) return [problem(path, "reproducibility-comparison.build", "Write every build as an object with id, inputs, config, tools, environment, and outputs.")];
  const problems: ReproducibilityProblem[] = [];
  if (typeof value["id"] !== "string" || value["id"].trim() === "") {
    problems.push(problem(`${path}/id`, "reproducibility-comparison.build", "Give every build a non-empty id."));
  }
  const inputs = value["inputs"];
  for (const section of ["locks", "data", "content"] as const) {
    if (!isRecord(inputs) || !isStringMap(inputs[section])) {
      problems.push(problem(`${path}/inputs`, "reproducibility-comparison.build", "Write `inputs` as { locks, data, content }, each mapping a relative path to a SHA-256."));
      break;
    }
  }
  if (isRecord(inputs)) {
    for (const section of ["locks", "data", "content"] as const) {
      const files = inputs[section];
      if (!isStringMap(files)) continue;
      for (const [file, digest] of Object.entries(files)) {
        if (!relativePath(file)) problems.push(problem(`${path}/inputs/${section}/${file}`, "reproducibility-comparison.path", "Write every input path relative, with forward slashes and no `..` segment."));
        if (!DIGEST.test(digest)) problems.push(problem(`${path}/inputs/${section}/${file}`, "reproducibility-comparison.digest", "Write every input digest as 64 lowercase hexadecimal characters."));
      }
    }
  }
  const config = value["config"];
  if (!isRecord(config) || typeof config["sha256"] !== "string" || !DIGEST.test(config["sha256"])) {
    problems.push(problem(`${path}/config`, "reproducibility-comparison.digest", "Write `config.sha256` as 64 lowercase hexadecimal characters."));
  }
  if (isRecord(config) && config["referenceDate"] !== undefined && (typeof config["referenceDate"] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(config["referenceDate"]))) {
    problems.push(problem(`${path}/config/referenceDate`, "reproducibility-comparison.config", "Write `referenceDate` as a single YYYY-MM-DD day, or leave it out."));
  }
  const tools = value["tools"];
  const theme = isRecord(tools) ? tools["theme"] : undefined;
  if (!isRecord(tools) || typeof tools["mizzen"] !== "string" || typeof tools["node"] !== "string" || !isRecord(theme) || typeof theme["name"] !== "string" || typeof theme["version"] !== "string") {
    problems.push(problem(`${path}/tools`, "reproducibility-comparison.build", "Write `tools` as the mizzen and node versions and the theme name and version."));
  }
  const environment = value["environment"];
  if (!isRecord(environment) || typeof environment["timezone"] !== "string" || environment["timezone"] === "" || typeof environment["locale"] !== "string" || environment["locale"] === "") {
    problems.push(problem(`${path}/environment`, "reproducibility-comparison.environment", "Write `environment.timezone` and `environment.locale` as non-empty strings."));
  }
  if (isRecord(environment)) {
    for (const key of ["lang", "sourceDateEpoch"] as const) {
      if (environment[key] !== undefined && typeof environment[key] !== "string") {
        problems.push(problem(`${path}/environment/${key}`, "reproducibility-comparison.environment", `Write \`environment.${key}\` as a string, or leave it out.`));
      }
    }
  }
  const outputs = value["outputs"];
  if (!isRecord(outputs) || typeof outputs["hash"] !== "string" || !DIGEST.test(outputs["hash"])) {
    problems.push(problem(`${path}/outputs/hash`, "reproducibility-comparison.digest", "Write `outputs.hash` as 64 lowercase hexadecimal characters."));
  }
  if (!isRecord(outputs) || !isStringMap(outputs["files"])) {
    problems.push(problem(`${path}/outputs`, "reproducibility-comparison.build", "Write `outputs` as { hash, files }, mapping every published path to a SHA-256."));
  } else {
    for (const [file, digest] of Object.entries(outputs["files"] as Record<string, string>)) {
      if (!relativePath(file)) problems.push(problem(`${path}/outputs/files/${file}`, "reproducibility-comparison.path", "Write every output path relative, with forward slashes and no `..` segment."));
      if (!DIGEST.test(digest)) problems.push(problem(`${path}/outputs/files/${file}`, "reproducibility-comparison.digest", "Write every output digest as 64 lowercase hexadecimal characters."));
    }
  }
  return problems;
}

/** Validates the public selection and detects a repeated path. */
function publicProblems(paths: readonly string[]): readonly ReproducibilityProblem[] {
  const problems: ReproducibilityProblem[] = [];
  const seen = new Set<string>();
  paths.forEach((path, index) => {
    if (!relativePath(path)) {
      problems.push(problem(`/public/${index}`, "reproducibility-comparison.path", "Name a relative input or output path, with forward slashes and no `..` segment."));
    } else if (seen.has(path)) {
      problems.push(problem(`/public/${index}`, "reproducibility-comparison.duplicate-public", `Remove the repeated public path ${path}.`));
    }
    seen.add(path);
  });
  return problems;
}

/** Every problem, in path then code order so a reversed input gives the same list. */
function orderedProblems(problems: readonly ReproducibilityProblem[]): ReproducibilityProblem[] {
  return [...problems].sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message));
}

/** Builds the public comparison from two isolated build records. */
export function createReproducibilityComparison(input: ReproducibilityComparisonInput): ReproducibilityComparisonResult {
  const top = topProblems(input);
  if (top.length > 0) return { problems: orderedProblems(top) };

  const problems: ReproducibilityProblem[] = [];
  if (input.builds.length !== 2) {
    problems.push(problem("/builds", "reproducibility-comparison.builds", "Supply exactly two isolated builds so there is something to compare."));
  }
  input.builds.forEach((build, index) => problems.push(...buildProblems(build, index)));
  const ids = (input.builds as readonly unknown[]).filter((build) => isRecord(build) && typeof build["id"] === "string" && build["id"] !== "").map((build) => (build as { id: string }).id);
  if (new Set(ids).size !== ids.length) {
    problems.push(problem("/builds", "reproducibility-comparison.builds", "Give the two builds different ids so the report can name them."));
  }
  problems.push(...publicProblems(input.public));
  if (problems.length > 0) return { problems: orderedProblems(problems) };

  const builds = [...input.builds].sort((a, b) => byCodePoint(a.id, b.id));
  const differences = compareReproducibilityBuilds(builds[0]!, builds[1]!);
  const publicPaths = new Set(input.public);
  const shown = differences.filter((difference) => publishable(difference, publicPaths));
  const first = shown[0];
  const blocking = differences.some((difference) => difference.category !== "environment");
  const verdict: ReproducibilityVerdict = blocking ? "diverged" : "reproduced";
  const receipts: ReproducibilityBuildReceipt[] = builds.map((build) => ({
    id: build.id,
    receipt: sha256(canonicalJson(build)),
    outputs: build.outputs.hash,
  }));
  const reason =
    verdict === "diverged"
      ? first === undefined
        ? "The builds diverge, but every differing path is withheld."
        : `The builds diverge, and the first public difference is ${first.category} at ${first.path}.`
      : differences.length === 0
        ? "Both builds recorded the same locked inputs, configuration, tools, and output digests."
        : "The builds recorded the same locked inputs, configuration, tool versions, and output digests; only their environment differs.";

  const body = {
    version: VERSION as 1,
    format: "mizzen-reproducibility-comparison" as const,
    builds: receipts,
    verdict,
    reason,
    ...(first === undefined ? {} : { first }),
    differences: shown,
    withheld: differences.length - shown.length,
  };
  return { report: { ...body, id: sha256(canonicalJson(body)) }, problems: [] };
}

/** The report as canonical JSON with one trailing LF; two producers give the same bytes. */
export function reproducibilityComparisonJson(report: ReproducibilityComparison): string {
  return `${canonicalJson(report)}\n`;
}

/** Escapes text for HTML text and attribute values. */
function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

/** One difference as a table row, with the two values when both sides have one. */
function differenceRow(difference: ReproducibilityDifference): string {
  const cell = (value: string | undefined): string => (value === undefined ? "(absent)" : `<code>${escapeHtml(value)}</code>`);
  return `<tr><td>${escapeHtml(difference.category)}</td><td><code>${escapeHtml(difference.path)}</code></td><td>${cell(difference.before)}</td><td>${cell(difference.after)}</td></tr>`;
}

/** The report as one deterministic HTML page. */
export function reproducibilityComparisonHtml(report: ReproducibilityComparison): string {
  const lines: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Reproducibility comparison</title>",
    "</head>",
    "<body>",
    "<main>",
    "<h1>Reproducibility comparison</h1>",
    `<p class="verdict ${report.verdict}">${report.verdict === "reproduced" ? "Reproduced" : "Diverged"}: ${escapeHtml(report.reason)}</p>`,
    `<p class="id">Report <code>${escapeHtml(report.id)}</code></p>`,
    "<section id=\"builds\">",
    "<h2>Builds</h2>",
    "<ul>",
  ];
  for (const build of report.builds) {
    lines.push(`<li><code>${escapeHtml(build.id)}</code> outputs <code>${escapeHtml(build.outputs)}</code>, receipt <code>${escapeHtml(build.receipt)}</code></li>`);
  }
  lines.push("</ul>", "</section>", "<section id=\"differences\">", "<h2>Differences</h2>");
  if (report.first === undefined) {
    lines.push('<p class="empty">No public difference.</p>');
  } else {
    lines.push(`<p class="first">First difference: ${escapeHtml(report.first.category)} at <code>${escapeHtml(report.first.path)}</code>.</p>`);
  }
  if (report.differences.length > 0) {
    lines.push("<table>", "<thead><tr><th>Category</th><th>Path</th><th>Before</th><th>After</th></tr></thead>", "<tbody>");
    for (const difference of report.differences) lines.push(differenceRow(difference));
    lines.push("</tbody>", "</table>");
  }
  lines.push(`<p class="withheld">${report.withheld} differing path${report.withheld === 1 ? "" : "s"} withheld.</p>`, "</section>", "</main>", "</body>", "</html>");
  return `${lines.join("\n")}\n`;
}
