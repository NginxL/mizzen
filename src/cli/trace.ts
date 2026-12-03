/**
 * `mizzen trace show|search|replay|export|handoff|audit ...`: read a recorded trace or audit ledger,
 * never run it.
 *
 * `show` prints the task, snapshot, stages, statuses, and evidence references. `search` filters
 * events by stage, file, task, and status. `replay` checks the recorded events against their order,
 * input hashes, and results, optionally against an expected replay, and writes nothing. `export`
 * writes only the authorized projection, with a file name derived from the trace hashes. `handoff`
 * prints what a new agent needs: the state, changes, decisions, and unfinished calls. `audit` reads
 * an audit ledger: query by actor, task, repository, outcome, and time range as JSON or Markdown,
 * verify its hash chain, export its authorized fields, retain old events with a receipt, or report
 * local alerts.
 *
 * Every subcommand reads one JSON file. A malformed trace is refused with its own path and code; a
 * replay difference exits 1; usage errors exit 2. `--json` prints the structured result instead of
 * the text summary.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { AuditAlertRules, AuditDocument, AuditEvent, AuditFilter, AuditOutcome, TraceDocument, TraceEventStatus, TraceStage } from "../contracts/trace.ts";
import { auditAlerts, auditJson, auditMarkdown, exportAudit, exportAuditJson, parseAudit, queryAudit, retainAudit, verifyAudit } from "../trace/audit.ts";
import { exportJson, exportTrace } from "../trace/export.ts";
import { handoffOf } from "../trace/handoff.ts";
import { parseTrace } from "../trace/parse.ts";
import { compactSummary, searchTrace, summaryOf, TRACE_STAGES, TRACE_STATUSES } from "../trace/query.ts";
import { replayTrace } from "../trace/replay.ts";

/** Where the command prints. */
export interface TraceIo {
  readonly write: (message: string) => void;
  readonly error: (message: string) => void;
}

export const traceUsage = `Usage: mizzen trace <subcommand> <trace.json> [options]

  show <trace.json>         Print the task, snapshot, stages, statuses, and evidence
  search <trace.json>       Print events matching --stage, --file, --task, and --status
  replay <trace.json>       Check the recorded order, input hashes, and results; writes nothing
  export <trace.json>       Write or print only the authorized fields
  handoff <trace.json>      Print the state, changes, decisions, and remaining work

Options:
  --json                 Print the structured result
  --stage <stage>        For search: context, edit, verify, decision, or handoff
  --file <path>          For search: a site-relative file
  --task <id|text>       For search: a task id or part of its goal
  --status <status>      For search: ok, failed, refused, or skipped
  --snapshot <id>        For replay: the snapshot the replay must run against
  --expect <trace.json>  For replay: a second trace to compare, event by event
  --out <dir>            For export: write <dir>/<trace-id>.json instead of stdout
`;

export const auditUsage = `Usage: mizzen trace audit [verify|export|retain|alerts] <audit.json> [options]

  audit <audit.json>         Print events matching the filters, as JSON or Markdown
  audit verify <audit.json>  Check every event hash, the chain, and the ledger id; writes nothing
  audit export <audit.json>  Write or print only the authorized, redacted fields
  audit retain <audit.json>  Remove events older than --before and record a retention receipt
  audit alerts <audit.json>  Print denial, failure, and budget alerts as machine-readable JSON

Options:
  --format json|markdown  For query and export: the output format (default json)
  --json                  Alias for --format json
  --actor <id>            For query: an agent id, or the person or service it acted for
  --task <id|text>        For query: a task id or part of its goal
  --repo <reference>      For query: an exact repository reference
  --outcome <outcome>     For query: allowed, denied, failed, or skipped
  --since <instant>       For query: events at or after this ISO-8601 UTC instant
  --until <instant>       For query: events at or before this ISO-8601 UTC instant
  --out <file>            For export or retain: write the ledger to this file
  --before <instant>      For retain: remove events recorded before this instant
  --at <instant>          For retain: when the removal happened (defaults to --before)
  --policy <reference>    For retain: the retention policy (defaults to policy.audit-retention)
  --rules <rules.json>    For alerts: maxDurationMs, maxInputTokens, maxOutputTokens, maxToolCalls
`;

/** The outcomes a query may name. */
const AUDIT_OUTCOMES: readonly AuditOutcome[] = ["allowed", "denied", "failed", "skipped"];

/** An ISO-8601 UTC instant, the only shape a time filter accepts. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

/** One parsed audit invocation. */
interface AuditArgs {
  readonly mode: "query" | "verify" | "export" | "retain" | "alerts";
  readonly file: string;
  readonly format: "json" | "markdown";
  readonly actor?: string;
  readonly task?: string;
  readonly repository?: string;
  readonly outcome?: AuditOutcome;
  readonly since?: string;
  readonly until?: string;
  readonly out?: string;
  readonly before?: string;
  readonly at?: string;
  readonly policy?: string;
  readonly rules?: string;
}

/** Parses `trace audit` arguments after the `audit` command name. */
function parseAuditArgs(args: readonly string[]): AuditArgs | { readonly error: string } {
  const modes = ["verify", "export", "retain", "alerts"] as const;
  let mode: AuditArgs["mode"] = "query";
  let index = 0;
  if (args[0] !== undefined && (modes as readonly string[]).includes(args[0])) {
    mode = args[0] as AuditArgs["mode"];
    index = 1;
  }

  let file: string | undefined;
  let format: "json" | "markdown" = "json";
  let actor: string | undefined;
  let task: string | undefined;
  let repository: string | undefined;
  let outcome: AuditOutcome | undefined;
  let since: string | undefined;
  let until: string | undefined;
  let out: string | undefined;
  let before: string | undefined;
  let at: string | undefined;
  let policy: string | undefined;
  let rules: string | undefined;

  for (; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "-h" || arg === "--help") return { error: "" };
    if (arg === "--json") {
      format = "json";
      continue;
    }
    if (arg.startsWith("-")) {
      const next = args[++index];
      if (next === undefined || next.startsWith("-")) return { error: `${arg} needs a value` };
      if (arg === "--format") {
        if (next !== "json" && next !== "markdown") return { error: "--format must be json or markdown" };
        format = next;
      } else if (arg === "--actor") {
        actor = next;
      } else if (arg === "--task") {
        task = next;
      } else if (arg === "--repo" || arg === "--repository") {
        repository = next;
      } else if (arg === "--outcome") {
        if (!(AUDIT_OUTCOMES as readonly string[]).includes(next)) {
          return { error: `--outcome must be one of: ${AUDIT_OUTCOMES.join(", ")}` };
        }
        outcome = next as AuditOutcome;
      } else if (arg === "--since" || arg === "--until") {
        if (!INSTANT.test(next)) return { error: `${arg} must be an ISO-8601 UTC instant` };
        if (arg === "--since") since = next;
        else until = next;
      } else if (arg === "--out") {
        out = next;
      } else if (arg === "--before") {
        if (!INSTANT.test(next)) return { error: "--before must be an ISO-8601 UTC instant" };
        before = next;
      } else if (arg === "--at") {
        if (!INSTANT.test(next)) return { error: "--at must be an ISO-8601 UTC instant" };
        at = next;
      } else if (arg === "--policy") {
        policy = next;
      } else if (arg === "--rules") {
        rules = next;
      } else {
        return { error: `unknown option: ${arg}` };
      }
      continue;
    }
    if (file === undefined) file = arg;
    else return { error: `unexpected argument: ${arg}` };
  }

  if (file === undefined) return { error: `trace audit ${mode} needs an audit file` };
  const filtering = actor !== undefined || task !== undefined || repository !== undefined || outcome !== undefined || since !== undefined || until !== undefined;
  if (mode !== "query" && filtering) {
    return { error: "--actor, --task, --repo, --outcome, --since, and --until are only valid for trace audit" };
  }
  if (mode !== "query" && mode !== "export" && format !== "json") {
    return { error: "--format is only valid for trace audit and trace audit export" };
  }
  if (mode !== "export" && mode !== "retain" && out !== undefined) {
    return { error: "--out is only valid for trace audit export and trace audit retain" };
  }
  if (mode !== "retain" && (before !== undefined || at !== undefined || policy !== undefined)) {
    return { error: "--before, --at, and --policy are only valid for trace audit retain" };
  }
  if (mode === "retain" && before === undefined) return { error: "trace audit retain needs --before" };
  if (mode !== "alerts" && rules !== undefined) return { error: "--rules is only valid for trace audit alerts" };
  return {
    mode,
    file,
    format,
    ...(actor === undefined ? {} : { actor }),
    ...(task === undefined ? {} : { task }),
    ...(repository === undefined ? {} : { repository }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(since === undefined ? {} : { since }),
    ...(until === undefined ? {} : { until }),
    ...(out === undefined ? {} : { out }),
    ...(before === undefined ? {} : { before }),
    ...(at === undefined ? {} : { at }),
    ...(policy === undefined ? {} : { policy }),
    ...(rules === undefined ? {} : { rules }),
  };
}

/** One parsed invocation. */
interface TraceArgs {
  readonly subcommand: "show" | "search" | "replay" | "export" | "handoff";
  readonly file: string;
  readonly json: boolean;
  readonly stage?: TraceStage;
  readonly eventFile?: string;
  readonly task?: string;
  readonly status?: TraceEventStatus;
  readonly snapshot?: string;
  readonly expect?: string;
  readonly out?: string;
}

/** Parses `trace` arguments after the command name. */
function parseTraceArgs(args: readonly string[]): TraceArgs | { readonly error: string } {
  const [subcommand, ...rest] = args;
  if (subcommand === undefined) return { error: "trace needs a subcommand: show, search, replay, export, or handoff" };
  if (subcommand === "-h" || subcommand === "--help") return { error: "" };
  if (
    subcommand !== "show" &&
    subcommand !== "search" &&
    subcommand !== "replay" &&
    subcommand !== "export" &&
    subcommand !== "handoff"
  ) {
    return { error: `unknown trace subcommand: ${subcommand}` };
  }

  let file: string | undefined;
  let json = false;
  let stage: TraceStage | undefined;
  let eventFile: string | undefined;
  let task: string | undefined;
  let status: TraceEventStatus | undefined;
  let snapshot: string | undefined;
  let expect: string | undefined;
  let out: string | undefined;

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    const value = (): string | { readonly error: string } => {
      const next = rest[++index];
      if (next === undefined || next.startsWith("-")) return { error: `${arg} needs a value` };
      return next;
    };
    if (arg === "-h" || arg === "--help") return { error: "" };
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg.startsWith("-")) {
      const given = value();
      if (typeof given !== "string") return given;
      if (arg === "--stage") {
        if (!(TRACE_STAGES as readonly string[]).includes(given)) {
          return { error: `--stage must be one of: ${TRACE_STAGES.join(", ")}` };
        }
        stage = given as TraceStage;
      } else if (arg === "--file") {
        eventFile = given;
      } else if (arg === "--task") {
        task = given;
      } else if (arg === "--status") {
        if (!(TRACE_STATUSES as readonly string[]).includes(given)) {
          return { error: `--status must be one of: ${TRACE_STATUSES.join(", ")}` };
        }
        status = given as TraceEventStatus;
      } else if (arg === "--snapshot") {
        snapshot = given;
      } else if (arg === "--expect") {
        expect = given;
      } else if (arg === "--out") {
        out = given;
      } else {
        return { error: `unknown option: ${arg}` };
      }
      continue;
    }
    if (file === undefined) file = arg;
    else return { error: `unexpected argument: ${arg}` };
  }

  if (file === undefined) return { error: `trace ${subcommand} needs a trace file` };
  if (subcommand !== "search" && (stage !== undefined || eventFile !== undefined || task !== undefined || status !== undefined)) {
    return { error: `--stage, --file, --task, and --status are only valid for trace search` };
  }
  if (subcommand !== "replay" && (snapshot !== undefined || expect !== undefined)) {
    return { error: `--snapshot and --expect are only valid for trace replay` };
  }
  if (subcommand !== "export" && out !== undefined) return { error: "--out is only valid for trace export" };
  return {
    subcommand,
    file,
    json,
    ...(stage === undefined ? {} : { stage }),
    ...(eventFile === undefined ? {} : { eventFile }),
    ...(task === undefined ? {} : { task }),
    ...(status === undefined ? {} : { status }),
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(expect === undefined ? {} : { expect }),
    ...(out === undefined ? {} : { out }),
  };
}

/** Reads and validates one trace file. */
async function readTrace(file: string, io: TraceIo): Promise<TraceDocument | undefined> {
  let text: string;
  try {
    text = await readFile(resolve(file), "utf8");
  } catch (err) {
    io.error(`mizzen: trace: cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    io.error(`mizzen: trace: ${file} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
  const parsed = parseTrace(value);
  if (parsed.trace === undefined) {
    for (const problem of parsed.problems) {
      io.error(`mizzen: trace: ${file}${problem.path}: ${problem.message} (${problem.code})`);
    }
    return undefined;
  }
  return parsed.trace;
}

/** Runs `mizzen trace`; returns the exit code. */
export async function runTrace(args: readonly string[], io: TraceIo): Promise<number> {
  if (args[0] === "audit") return runAudit(args.slice(1), io);
  if (args.length === 0 || args[0] === "-h" || args[0] === "--help" || args[0] === "help") {
    io.write(`${traceUsage.replace(/\n$/, "")}\n`);
    return 0;
  }
  const parsed = parseTraceArgs(args);
  if ("error" in parsed) {
    if (parsed.error === "") {
      io.write(`${traceUsage.replace(/\n$/, "")}\n`);
      return 0;
    }
    io.error(`mizzen: ${parsed.error}\n\n${traceUsage}`);
    return 2;
  }

  const trace = await readTrace(parsed.file, io);
  if (trace === undefined) return 2;

  if (parsed.subcommand === "show") {
    const summary = compactSummary(summaryOf(trace));
    if (parsed.json) {
      io.write(`${JSON.stringify(summary, null, 2)}\n`);
      return 0;
    }
    io.write(showText(trace));
    return 0;
  }

  if (parsed.subcommand === "search") {
    const events = searchTrace(trace, {
      ...(parsed.stage === undefined ? {} : { stage: parsed.stage }),
      ...(parsed.eventFile === undefined ? {} : { file: parsed.eventFile }),
      ...(parsed.task === undefined ? {} : { task: parsed.task }),
      ...(parsed.status === undefined ? {} : { status: parsed.status }),
    });
    if (parsed.json) {
      io.write(`${JSON.stringify(events, null, 2)}\n`);
      return 0;
    }
    if (events.length === 0) io.write("mizzen trace: no events match\n");
    for (const event of events) {
      const file = event.file === undefined ? "" : ` ${event.file}`;
      const result = event.result === null ? "" : ` -> ${event.result}`;
      io.write(`#${event.sequence} ${event.stage} ${event.kind} ${event.capability} ${event.status}${file}${result}\n`);
    }
    return 0;
  }

  if (parsed.subcommand === "replay") {
    let expect: unknown;
    if (parsed.expect !== undefined) {
      try {
        expect = JSON.parse(await readFile(resolve(parsed.expect), "utf8")) as unknown;
      } catch (err) {
        io.error(`mizzen: trace: cannot read ${parsed.expect}: ${err instanceof Error ? err.message : String(err)}`);
        return 2;
      }
    }
    const result = replayTrace(trace, {
      ...(parsed.snapshot === undefined ? {} : { snapshot: parsed.snapshot }),
      ...(expect === undefined ? {} : { expect }),
    });
    if (parsed.json) {
      io.write(`${JSON.stringify(result, null, 2)}\n`);
      return result.ok ? 0 : 1;
    }
    if (result.ok) {
      io.write(`mizzen trace: replay ok: ${result.events} events at snapshot ${result.snapshot}; nothing was written\n`);
      return 0;
    }
    for (const problem of result.problems) io.error(`mizzen: trace: ${problem.message} (${problem.code})`);
    for (const difference of result.differences) {
      io.error(`mizzen: trace: ${difference.path}: expected ${difference.expected}, got ${difference.actual} (${difference.kind})`);
    }
    return 1;
  }

  if (parsed.subcommand === "export") {
    let exported;
    try {
      exported = exportTrace(trace);
    } catch (err) {
      io.error(`mizzen: trace: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
    if (parsed.out === undefined) {
      io.write(exportJson(exported));
      return 0;
    }
    const folder = resolve(parsed.out);
    await mkdir(folder, { recursive: true });
    await writeFile(resolve(folder, exported.filename), exportJson(exported), "utf8");
    io.write(`mizzen trace: exported ${exported.filename}\n`);
    return 0;
  }

  const handoff = handoffOf(trace);
  if (parsed.json) {
    io.write(`${JSON.stringify(handoff, null, 2)}\n`);
    return 0;
  }
  io.write(handoffText(handoff));
  return 0;
}

/** The text `show` prints. */
function showText(trace: TraceDocument): string {
  const summary = summaryOf(trace);
  const lines = [
    `trace ${summary.id}`,
    `task ${summary.task.id} ${summary.task.goal}`,
    `snapshot ${summary.snapshot}`,
    `events ${summary.events}, receipts ${summary.receipts}`,
    ...summary.stages.filter((row) => row.events > 0).map((row) => `stage ${row.stage} ${row.events}`),
    ...summary.statuses.filter((row) => row.events > 0).map((row) => `status ${row.status} ${row.events}`),
    ...summary.evidence.map((reference) => `evidence ${reference}`),
    ...(summary.truncation === undefined ? [] : [`truncation ${summary.truncation.summary}`]),
  ];
  return `${lines.join("\n")}\n`;
}

/** The text `handoff` prints. */
function handoffText(handoff: ReturnType<typeof handoffOf>): string {
  const lines = [
    `task ${handoff.task.id} ${handoff.task.goal}`,
    `snapshot ${handoff.snapshot}`,
    `state ${handoff.state ?? "none"}`,
    ...handoff.changes.map((receipt) => `change ${receipt.kind} ${receipt.reference}`),
    ...handoff.decisions.map((decision) => `decision ${decision.sequence} ${decision.kind} ${decision.reason} [${decision.policy}]`),
    ...handoff.remaining.map((item) => `remaining ${item.sequence} ${item.capability} ${item.status}${item.reason === undefined ? "" : ` ${item.reason}`}`),
    ...handoff.receipts.map((receipt) => `receipt ${receipt.kind} ${receipt.reference}`),
    ...(handoff.truncation === undefined ? [] : [`truncation ${handoff.truncation.summary}`]),
  ];
  return `${lines.join("\n")}\n`;
}

/** Reads and decodes one JSON file, or reports why it cannot. */
async function readAuditJson(file: string, io: TraceIo): Promise<unknown | undefined> {
  let text: string;
  try {
    text = await readFile(resolve(file), "utf8");
  } catch (err) {
    io.error(`mizzen: trace: cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    io.error(`mizzen: trace: ${file} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** Prints every audit problem at its own path and code. */
function printAuditProblems(file: string, problems: readonly { readonly path: string; readonly code: string; readonly message: string }[], io: TraceIo): void {
  for (const problem of problems) io.error(`mizzen: trace: ${file}${problem.path}: ${problem.message} (${problem.code})`);
}

/** The audit rules a JSON file names, or `undefined` when a value is not a non-negative integer. */
function rulesFrom(value: unknown): AuditAlertRules | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const rules: Record<string, number> = {};
  for (const key of ["maxDurationMs", "maxInputTokens", "maxOutputTokens", "maxToolCalls"] as const) {
    const given = record[key];
    if (given === undefined) continue;
    if (!Number.isInteger(given) || (given as number) < 0) return undefined;
    rules[key] = given as number;
  }
  return rules;
}

/** Writes one text file, creating its parent folder. */
async function writeAuditFile(file: string, text: string): Promise<void> {
  await mkdir(dirname(resolve(file)), { recursive: true });
  await writeFile(resolve(file), text, "utf8");
}

/** Runs `mizzen trace audit`; returns the exit code. */
export async function runAudit(args: readonly string[], io: TraceIo): Promise<number> {
  if (args.length === 0 || args[0] === "-h" || args[0] === "--help" || args[0] === "help") {
    io.write(`${auditUsage.replace(/\n$/, "")}\n`);
    return 0;
  }
  const parsed = parseAuditArgs(args);
  if ("error" in parsed) {
    if (parsed.error === "") {
      io.write(`${auditUsage.replace(/\n$/, "")}\n`);
      return 0;
    }
    io.error(`mizzen: ${parsed.error}\n\n${auditUsage}`);
    return 2;
  }

  const value = await readAuditJson(parsed.file, io);
  if (value === undefined) return 2;

  if (parsed.mode === "verify") {
    const verified = verifyAudit(value);
    if (!verified.ok) printAuditProblems(parsed.file, verified.problems, io);
    if (parsed.format === "json") {
      io.write(`${JSON.stringify(verified, null, 2)}\n`);
    } else if (verified.ok) {
      const audit = parseAudit(value).audit!;
      io.write(`mizzen trace: audit ok: ${audit.id} (${audit.events.length} events); nothing was written\n`);
    }
    return verified.ok ? 0 : 1;
  }

  const result = parseAudit(value);
  if (result.audit === undefined) {
    printAuditProblems(parsed.file, result.problems, io);
    return 2;
  }
  const audit = result.audit;

  if (parsed.mode === "query") {
    const filter: AuditFilter = {
      ...(parsed.actor === undefined ? {} : { actor: parsed.actor }),
      ...(parsed.task === undefined ? {} : { task: parsed.task }),
      ...(parsed.repository === undefined ? {} : { repository: parsed.repository }),
      ...(parsed.outcome === undefined ? {} : { outcome: parsed.outcome }),
      ...(parsed.since === undefined ? {} : { since: parsed.since }),
      ...(parsed.until === undefined ? {} : { until: parsed.until }),
    };
    const events = queryAudit(audit, filter);
    io.write(parsed.format === "json" ? auditJson(events) : auditMarkdown(events));
    return 0;
  }

  if (parsed.mode === "export") {
    let exported;
    try {
      exported = exportAudit(value);
    } catch (err) {
      io.error(`mizzen: trace: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
    const text = exportAuditJson(exported);
    if (parsed.out === undefined) {
      io.write(text);
      return 0;
    }
    await writeAuditFile(parsed.out, text);
    io.write(`mizzen trace: exported ${exported.filename}\n`);
    return 0;
  }

  if (parsed.mode === "retain") {
    let retained;
    try {
      retained = retainAudit(audit, {
        before: parsed.before!,
        policy: parsed.policy ?? "policy.audit-retention",
        ...(parsed.at === undefined ? {} : { at: parsed.at }),
      });
    } catch (err) {
      io.error(`mizzen: trace: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
    if (retained.receipt === undefined) {
      io.write(`mizzen trace: no events were recorded before ${parsed.before}\n`);
      return 0;
    }
    const text = `${JSON.stringify(retained.audit, null, 2)}\n`;
    if (parsed.out === undefined) {
      io.write(text);
    } else {
      await writeAuditFile(parsed.out, text);
    }
    io.write(`mizzen trace: removed ${retained.receipt.removed.length} events; the retention receipt names each hash\n`);
    return 0;
  }

  let rules: AuditAlertRules = {};
  if (parsed.rules !== undefined) {
    const rulesValue = await readAuditJson(parsed.rules, io);
    if (rulesValue === undefined) return 2;
    const given = rulesFrom(rulesValue);
    if (given === undefined) {
      io.error("mizzen: trace: rules must be an object of non-negative whole numbers: maxDurationMs, maxInputTokens, maxOutputTokens, maxToolCalls");
      return 2;
    }
    rules = given;
  }
  const report = auditAlerts(audit, rules);
  io.write(`${JSON.stringify(report, null, 2)}\n`);
  return report.status === "ok" ? 0 : 1;
}
