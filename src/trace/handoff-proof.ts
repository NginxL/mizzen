/**
 * The Agent Handoff Proof (#1648): project a parsed trace into one shareable JSON document a fresh consumer verifies
 * and replays without the process that produced it.
 *
 * The proof copies named fields only: the task, the change receipts, the evidence references, the verification events,
 * and the work that did not finish. It adds no second trace vocabulary and no place for a prompt or a chain of
 * thought. A reference the reader's audience may not see is withheld before either the summary or the embedded trace
 * is built, and the filtered trace gets its own derived id, so replay still checks what the consumer actually reads.
 *
 * Building, verifying, and replaying read no file, network, clock, or environment.
 */
import { createHash } from "node:crypto";
import type {
  AgentHandoffCheck,
  AgentHandoffInput,
  AgentHandoffProblem,
  AgentHandoffProof,
  AgentHandoffRemaining,
  AgentHandoffReplay,
  AgentHandoffResult,
  AgentHandoffVerification,
  AgentHandoffVerifyOptions,
  AgentHandoffVersion,
} from "../contracts/agent-handoff.ts";
import type { TraceDocument, TraceEvent, TraceLinks, TraceReceipt } from "../contracts/trace.ts";
import type { VisibilityValue } from "../contracts/permissions.ts";
import { AGENT_HANDOFF_VERSION } from "../contracts/version.ts";
import { canonicalJson } from "../data/canonical.ts";
import { normalizeVisibility, visibleTo } from "../permissions/visibility.ts";
import { parseTrace, traceIdOf } from "./parse.ts";
import { replayTrace } from "./replay.ts";
import { referenceProblem } from "./safe.ts";

/** The only proof version this release writes and reads. */
const VERSION: AgentHandoffVersion = AGENT_HANDOFF_VERSION;

/** The format marker every proof carries. */
const FORMAT = "mizzen-agent-handoff-proof" as const;

/** The receipt kinds that name a change. */
const CHANGE_KINDS: readonly TraceReceipt["kind"][] = ["patch", "proof", "diff"];

/** The link fields that name a reference. */
const LINK_KEYS = ["pack", "patch", "transaction", "diff"] as const;

/** The fields version 1 names, and nothing else. */
const INPUT_KEYS = ["version", "trace", "access", "audience"] as const;
const PROOF_KEYS = [
  "version",
  "format",
  "task",
  "snapshot",
  "state",
  "sourceTrace",
  "audience",
  "change",
  "evidence",
  "checks",
  "remaining",
  "withheld",
  "trace",
  "digest",
] as const;
const ACCESS_KEYS = ["reference", "visibility"] as const;
const CHECK_KEYS = ["sequence", "capability", "status", "result"] as const;
const REMAINING_KEYS = ["sequence", "capability", "status", "reason"] as const;
const RECEIPT_KEYS = ["id", "kind", "reference"] as const;

/** An object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-empty string, unchanged. */
function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** A list of non-empty strings. */
function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isText);
}

/** A lowercase SHA-256. */
function isHash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

/** A string when the value is one; `""` otherwise. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Sorts by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** One problem, with a JSON Pointer and a sentence that says what to write instead. */
function problem(path: string, code: string, message: string): AgentHandoffProblem {
  return { path, code, message };
}

/** Every problem in path, code, then message order, so a reversed input gives the same list. */
function ordered(problems: readonly AgentHandoffProblem[]): readonly AgentHandoffProblem[] {
  return [...problems].sort(
    (a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message),
  );
}

/** The digest of a proof without its `digest`: a domain-separated SHA-256 of canonical JSON. */
function digestOf(body: unknown): string {
  return createHash("sha256").update(`mizzen-agent-handoff\0${canonicalJson(body)}`).digest("hex");
}

/** The proof fields `digest` covers, in the shape a consumer re-hashes. */
function bodyOf(record: Record<string, unknown>): Record<string, unknown> {
  return {
    version: record.version,
    format: record.format,
    task: record.task,
    snapshot: record.snapshot,
    state: record.state,
    sourceTrace: record.sourceTrace,
    audience: record.audience,
    change: record.change,
    evidence: record.evidence,
    checks: record.checks,
    remaining: record.remaining,
    withheld: record.withheld,
    trace: record.trace,
  };
}

/** Refuses every key outside `allowed`, so a hidden prompt or conversation field cannot be carried. */
function closed(
  record: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  problems: AgentHandoffProblem[],
  what: string,
): void {
  for (const key of Object.keys(record)) {
    if (allowed.includes(key)) continue;
    problems.push(
      problem(
        `${path}/${key}`,
        "agent-handoff.unknown-key",
        `Remove the ${what} field \`${key}\`; the public proof holds no prompt, model, or conversation data.`,
      ),
    );
  }
}

/** The reader's audiences, sorted and deduplicated. */
function audienceOf(value: unknown, problems: AgentHandoffProblem[]): readonly string[] {
  if (value === undefined) return [];
  if (!isTextList(value)) {
    problems.push(
      problem("/audience", "agent-handoff.audience", "Supply `audience` as a list of non-empty names, or omit it."),
    );
    return [];
  }
  return [...new Set(value)].sort(byCodePoint);
}

/** The visibility rules, keyed by reference; an absent rule is public and a repeated one is refused. */
function accessOf(value: unknown, problems: AgentHandoffProblem[]): ReadonlyMap<string, VisibilityValue> {
  const rules = new Map<string, VisibilityValue>();
  if (value === undefined) return rules;
  if (!Array.isArray(value)) {
    problems.push(problem("/access", "agent-handoff.access", "Supply `access` as a list of reference rules, or omit it."));
    return rules;
  }
  value.forEach((entry, index) => {
    const path = `/access/${index}`;
    if (!isRecord(entry)) {
      problems.push(problem(path, "agent-handoff.access", "An access rule must be an object with a reference and a visibility."));
      return;
    }
    closed(entry, ACCESS_KEYS, path, problems, "access");
    if (!isText(entry.reference)) {
      problems.push(problem(`${path}/reference`, "agent-handoff.access", "An access rule needs a non-empty reference."));
      return;
    }
    const unsafe = referenceProblem(entry.reference);
    if (unsafe !== undefined) {
      problems.push(problem(`${path}/reference`, "agent-handoff.access", `The reference ${unsafe}.`));
      return;
    }
    const normalized = normalizeVisibility(entry.visibility);
    if (normalized.problem !== undefined) {
      problems.push(problem(`${path}/visibility`, "agent-handoff.visibility", normalized.problem));
      return;
    }
    if (normalized.visibility === undefined) {
      problems.push(
        problem(`${path}/visibility`, "agent-handoff.visibility", "Supply `visibility` as `public`, `private`, or a list of audiences."),
      );
      return;
    }
    if (rules.has(entry.reference)) {
      problems.push(
        problem(`${path}/reference`, "agent-handoff.duplicate-access", `The reference "${entry.reference}" is listed twice; keep one rule.`),
      );
      return;
    }
    rules.set(entry.reference, normalized.visibility);
  });
  return rules;
}

/** One event with the references this reader may not see removed; `withheld` counts every drop. */
function filteredEvent(
  event: TraceEvent,
  visible: (reference: string) => boolean,
): { readonly event: TraceEvent; readonly withheld: number } {
  const next: { -readonly [K in keyof TraceEvent]: TraceEvent[K] } = { ...event };
  let withheld = 0;
  if (next.result !== null && !visible(next.result)) {
    next.result = null;
    withheld += 1;
  }
  if (next.file !== undefined && !visible(next.file)) {
    delete next.file;
    withheld += 1;
  }
  if (next.links !== undefined) {
    const links: TraceLinks = { ...next.links };
    for (const key of LINK_KEYS) {
      const reference = links[key];
      if (reference === undefined || visible(reference)) continue;
      delete links[key];
      withheld += 1;
    }
    if (Object.keys(links).length === 0) delete next.links;
    else next.links = links;
  }
  return { event: next, withheld };
}

/** Warns about a field inside a check or remaining entry, where no other field is welcome. */
function closedEntries(
  value: unknown,
  path: string,
  allowed: readonly string[],
  what: string,
  problems: AgentHandoffProblem[],
): void {
  if (!Array.isArray(value)) return;
  value.forEach((entry, index) => {
    if (isRecord(entry)) closed(entry, allowed, `${path}/${index}`, problems, what);
  });
}

/**
 * Builds the proof. Shape problems stop the build; a reference the reader may not see is withheld, not refused, so the
 * rest of the handoff stays reviewable.
 */
export function buildAgentHandoffProof(input: AgentHandoffInput): AgentHandoffResult {
  if (!isRecord(input)) {
    return { problems: [problem("", "agent-handoff.version", "Supply an object with version 1.")] };
  }
  const problems: AgentHandoffProblem[] = [];
  if (input.version !== VERSION) {
    problems.push(problem("/version", "agent-handoff.version", "Set version to 1; this release reads no other version."));
  }
  for (const key of Object.keys(input)) {
    if ((INPUT_KEYS as readonly string[]).includes(key)) continue;
    problems.push(
      problem(`/${key}`, "agent-handoff.unknown-key", `Remove /${key}; version 1 does not name that field.`),
    );
  }
  const audience = audienceOf(input.audience, problems);
  const rules = accessOf(input.access, problems);

  const parsed = parseTrace(input.trace);
  if (parsed.trace === undefined) {
    for (const entry of parsed.problems) {
      problems.push(problem(`/trace${entry.path}`, "agent-handoff.trace", `${entry.code}: ${entry.message}`));
    }
  }
  if (problems.length > 0 || parsed.trace === undefined) return { problems: ordered(problems) };
  const source = parsed.trace;

  const visible = (reference: string): boolean => visibleTo(rules.get(reference), audience);
  let withheld = 0;
  const events = source.events.map((event) => {
    const filtered = filteredEvent(event, visible);
    withheld += filtered.withheld;
    return filtered.event;
  });
  const receipts: TraceReceipt[] = [];
  for (const receipt of source.receipts) {
    if (visible(receipt.reference)) receipts.push(receipt);
    else withheld += 1;
  }
  const trace: TraceDocument = {
    version: 1,
    id: traceIdOf({
      version: 1,
      task: source.task,
      snapshot: source.snapshot,
      events,
      receipts,
      ...(source.truncation === undefined ? {} : { truncation: source.truncation }),
    }),
    task: source.task,
    snapshot: source.snapshot,
    events,
    receipts,
    nondeterministic: source.nondeterministic,
    ...(source.truncation === undefined ? {} : { truncation: source.truncation }),
  };

  const change = receipts.filter((receipt) => CHANGE_KINDS.includes(receipt.kind));
  const checks: AgentHandoffCheck[] = events
    .filter((event) => event.kind === "verify")
    .map((event) => ({
      sequence: event.sequence,
      capability: event.capability,
      status: event.status,
      ...(event.result === null ? {} : { result: event.result }),
    }));
  const remaining: AgentHandoffRemaining[] = events
    .filter((event) => event.status !== "ok")
    .map((event) => ({
      sequence: event.sequence,
      capability: event.capability,
      status: event.status,
      ...(event.reason === undefined ? {} : { reason: event.reason }),
    }));
  const evidence = [
    ...new Set([
      ...receipts.map((receipt) => receipt.reference),
      ...events.flatMap((event) => (event.result === null ? [] : [event.result])),
    ]),
  ].sort(byCodePoint);

  const body = {
    version: VERSION,
    format: FORMAT,
    task: { id: source.task.id, goal: source.task.goal },
    snapshot: source.snapshot.id,
    state: events.at(-1)?.status ?? null,
    sourceTrace: source.id,
    audience,
    change,
    evidence,
    checks,
    remaining,
    withheld,
    trace,
  };
  return { proof: { ...body, digest: digestOf(body) }, problems: [] };
}

/** The proof as canonical JSON with one trailing LF; two producers give the same bytes. */
export function agentHandoffProofJson(proof: AgentHandoffProof): string {
  return `${canonicalJson(proof)}\n`;
}

/** Reads an untrusted proof, checking its shape, digest, trace, and every summary entry against that trace. */
export function verifyAgentHandoffProof(
  value: unknown,
  options: AgentHandoffVerifyOptions = {},
): AgentHandoffVerification {
  if (!isRecord(value)) {
    return {
      ok: false,
      digest: "",
      snapshot: "",
      problems: [problem("", "agent-handoff.version", "Supply one Agent Handoff Proof object.")],
    };
  }
  const record = value;
  const problems: AgentHandoffProblem[] = [];
  closed(record, PROOF_KEYS, "", problems, "proof");

  if (record.version !== VERSION) {
    problems.push(problem("/version", "agent-handoff.version", "Set version to 1; this release reads no other version."));
  }
  if (record.format !== FORMAT) {
    problems.push(problem("/format", "agent-handoff.format", `Set format to "${FORMAT}".`));
  }

  const parsed = parseTrace(record.trace);
  const trace = parsed.trace;
  if (trace === undefined) {
    for (const entry of parsed.problems) {
      problems.push(problem(`/trace${entry.path}`, "agent-handoff.trace", `${entry.code}: ${entry.message}`));
    }
  }

  const digest = textOf(record.digest);
  const snapshot = trace?.snapshot.id ?? "";
  if (trace !== undefined) {
    if (!isHash(record.digest)) {
      problems.push(
        problem("/digest", "agent-handoff.digest", "Supply `digest` as the 64-character SHA-256 of this proof without it."),
      );
    } else if (record.digest !== digestOf(bodyOf(record))) {
      problems.push(
        problem("/digest", "agent-handoff.digest", "The digest does not match the proof; write it again instead of editing it."),
      );
    }

    if (record.snapshot !== trace.snapshot.id) {
      problems.push(problem("/snapshot", "agent-handoff.snapshot", "Set `snapshot` to the trace's snapshot id."));
    }
    if (options.snapshot !== undefined && options.snapshot !== trace.snapshot.id) {
      problems.push(
        problem(
          "/snapshot",
          "agent-handoff.snapshot",
          `The proof was built against \`${trace.snapshot.id}\`, not \`${options.snapshot}\`; replay needs the same input snapshot.`,
        ),
      );
    }

    const task = record.task;
    if (!isRecord(task) || task.id !== trace.task.id || task.goal !== trace.task.goal) {
      problems.push(problem("/task", "agent-handoff.summary", "Set `task` to the trace's task id and goal."));
    }
    if (record.state !== trace.events.at(-1)?.status) {
      problems.push(problem("/state", "agent-handoff.summary", "Set `state` to the status of the trace's last event."));
    }
    if (!isHash(record.sourceTrace)) {
      problems.push(problem("/sourceTrace", "agent-handoff.summary", "Supply `sourceTrace` as the trace id this proof came from."));
    }
    const audience = record.audience;
    if (!isTextList(audience)) {
      problems.push(problem("/audience", "agent-handoff.audience", "Supply `audience` as a sorted list of names."));
    } else if (canonicalJson(audience) !== canonicalJson([...new Set(audience)].sort(byCodePoint))) {
      problems.push(problem("/audience", "agent-handoff.summary", "Sort `audience` and remove duplicate names."));
    }
    if (!Number.isInteger(record.withheld) || (record.withheld as number) < 0) {
      problems.push(problem("/withheld", "agent-handoff.summary", "Supply `withheld` as a non-negative integer."));
    }

    closedEntries(record.change, "/change", RECEIPT_KEYS, "receipt", problems);
    closedEntries(record.checks, "/checks", CHECK_KEYS, "check", problems);
    closedEntries(record.remaining, "/remaining", REMAINING_KEYS, "remaining", problems);

    const expectedChange = trace.receipts.filter((receipt) => CHANGE_KINDS.includes(receipt.kind));
    const expectedChecks: AgentHandoffCheck[] = trace.events
      .filter((event) => event.kind === "verify")
      .map((event) => ({
        sequence: event.sequence,
        capability: event.capability,
        status: event.status,
        ...(event.result === null ? {} : { result: event.result }),
      }));
    const expectedRemaining: AgentHandoffRemaining[] = trace.events
      .filter((event) => event.status !== "ok")
      .map((event) => ({
        sequence: event.sequence,
        capability: event.capability,
        status: event.status,
        ...(event.reason === undefined ? {} : { reason: event.reason }),
      }));
    const expectedEvidence = [
      ...new Set([
        ...trace.receipts.map((receipt) => receipt.reference),
        ...trace.events.flatMap((event) => (event.result === null ? [] : [event.result])),
      ]),
    ].sort(byCodePoint);

    const claims: readonly [string, unknown, unknown][] = [
      ["/change", record.change, expectedChange],
      ["/evidence", record.evidence, expectedEvidence],
      ["/checks", record.checks, expectedChecks],
      ["/remaining", record.remaining, expectedRemaining],
    ];
    for (const [path, claimed, expected] of claims) {
      if (canonicalJson(claimed) === canonicalJson(expected)) continue;
      problems.push(
        problem(
          path,
          "agent-handoff.summary",
          `Publish exactly what the trace carries at ${path.slice(1)}; a proof cannot add, drop, or edit an entry.`,
        ),
      );
    }
  }

  const ok = problems.length === 0;
  return {
    ok,
    ...(ok ? { proof: record as unknown as AgentHandoffProof } : {}),
    digest,
    snapshot,
    problems: ordered(problems),
  };
}

/** Verifies one untrusted proof, then replays the trace it carries; a failed proof is never replayed. */
export function replayAgentHandoffProof(
  value: unknown,
  options: AgentHandoffVerifyOptions = {},
): AgentHandoffReplay {
  const verification = verifyAgentHandoffProof(value, options);
  if (!verification.ok || verification.proof === undefined) return { verification };
  return {
    verification,
    replay: replayTrace(
      verification.proof.trace,
      options.snapshot === undefined ? {} : { snapshot: options.snapshot },
    ),
  };
}
