/**
 * The audit ledger: who did what, for which task, under which policy and snapshot, and how it ended.
 *
 * An event keeps the actor and the identity it acted for, the action, capability, repository,
 * resource, policy, snapshot, outcome, and a safe receipt reference. It never keeps a prompt, a
 * query body, a token, a credential, or a machine-local path: free text is redacted, references are
 * checked, and the schema refuses unknown fields. Events are hash-chained, so a modified event
 * breaks its own hash and every later link; the ledger id covers the whole chain.
 *
 * Retention removes an event only by adding a receipt that names its sequence and hash. Surviving
 * events keep their bytes, their sequence, and their `previous` link, so the gap is explicit and a
 * later `parseAudit` accepts it only when a receipt names it.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { ErrorObject } from "ajv";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import type {
  AuditAlert,
  AuditAlertReport,
  AuditAlertRules,
  AuditActor,
  AuditAttribution,
  AuditDocument,
  AuditEvent,
  AuditExport,
  AuditFilter,
  AuditParseResult,
  AuditRemoval,
  AuditRetention,
  AuditRetentionResult,
  AuditTaskUsage,
  AuditUsage,
  AuditUsageReport,
} from "../contracts/trace.ts";
import type { TraceProblem } from "../contracts/trace.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";
import { hasPrivateReasoning, redactText, referenceProblem } from "./safe.ts";

/** The only audit ledger version. */
export const AUDIT_VERSION = 1;

/** The measurements a task total counts; an absent one is unknown. */
const USAGE_KEYS = ["durationMs", "inputTokens", "outputTokens", "toolCalls", "cpuMs", "memoryBytes"] as const;

// ajv is CommonJS: its default export is the class at run time, but its types name it.
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const schema = JSON.parse(
  readFileSync(new URL("../../schema/audit.schema.json", import.meta.url), "utf8"),
) as object;
const validateShape = new Ajv2020({ strict: true, allErrors: true, verbose: true }).compile(schema);

/** One event to append; the recorder derives the sequence, the previous hash, and the hash. */
export interface AuditAppendRequest {
  readonly task: AuditEvent["task"];
  readonly session?: string;
  readonly actor?: AuditActor;
  readonly delegator?: AuditEvent["delegator"];
  readonly action: AuditEvent["action"];
  readonly capability: AuditEvent["capability"];
  readonly resource?: string;
  readonly repository?: string;
  readonly policy: string;
  readonly snapshot: string;
  readonly outcome: AuditEvent["outcome"];
  readonly receipt?: string;
  readonly reason?: string;
  readonly usage?: AuditUsage;
  readonly at?: string;
}

/** An event the recorder or a retention pass refused; `problems` says why. */
export class AuditRecordError extends Error {
  readonly problems: readonly TraceProblem[];

  constructor(problems: readonly TraceProblem[]) {
    super(problems.map((problem) => problem.message).join(" "));
    this.name = "AuditRecordError";
    this.problems = problems;
  }
}

/** A ledger that cannot be exported; `problems` says why. */
export class AuditExportError extends Error {
  readonly problems: readonly TraceProblem[];

  constructor(problems: readonly TraceProblem[]) {
    super(problems.map((problem) => problem.message).join(" "));
    this.name = "AuditExportError";
    this.problems = problems;
  }
}

/** The hash of one event without its `hash` field. */
export function auditEventHashOf(event: Omit<AuditEvent, "hash">): string {
  return sha256(`mizzen-audit-event\0${canonicalJson(event)}`);
}

/** The ledger id: every event hash and retention receipt, in order. */
export function auditIdOf(events: readonly AuditEvent[], retention?: readonly AuditRetention[]): string {
  return sha256(
    `mizzen-audit\0${canonicalJson({
      version: AUDIT_VERSION,
      events,
      ...(retention === undefined ? {} : { retention }),
    })}`,
  );
}

/** Parses an audit ledger from an already-decoded JSON value such as `JSON.parse(text)`. */
export function parseAudit(value: unknown): AuditParseResult {
  if (!validateShape(value)) return { problems: problemsFromAjv(validateShape.errors ?? []) };
  if (hasPrivateReasoning(value)) {
    return {
      problems: [{
        path: "",
        code: "audit.private-reasoning",
        message: "An audit ledger keeps decisions and their reasons, never private model reasoning or chain of thought.",
      }],
    };
  }
  return normalize(value as RawAudit);
}

/** The shape ajv already accepted. */
interface RawAudit {
  readonly version: 1;
  readonly id?: string;
  readonly events: readonly AuditEvent[];
  readonly retention?: readonly AuditRetention[];
}

/** Fills the hashes, checks the chain, and refuses every rule a single field cannot express. */
function normalize(raw: RawAudit): AuditParseResult {
  const problems: TraceProblem[] = [];
  const events: AuditEvent[] = raw.events.map((event, index) => {
    const canonical = canonicalEvent(event, index, problems);
    const hash = auditEventHashOf(canonical);
    if (event.hash !== hash) {
      problems.push({
        path: `/events/${index}/hash`,
        code: "audit.hash",
        message: `The event hash does not match its content; expected \`${hash}\`.`,
      });
    }
    return { ...canonical, hash };
  });

  events.forEach((event, index) => {
    const last = index === 0 ? -1 : events[index - 1]!.sequence;
    if (event.sequence <= last) {
      problems.push({
        path: `/events/${index}/sequence`,
        code: "audit.sequence",
        message: `Event ${index} has sequence ${event.sequence}; sequences must increase.`,
      });
    }
  });

  const removed = new Map<string, number>();
  const removedSequences = new Set<number>();
  (raw.retention ?? []).forEach((receipt, receiptIndex) => {
    receipt.removed.forEach((removal, index) => {
      const path = `/retention/${receiptIndex}/removed/${index}`;
      if (removedSequences.has(removal.sequence)) {
        problems.push({ path, code: "audit.retention", message: `Sequence ${removal.sequence} is removed twice.` });
      }
      if (removed.has(removal.hash)) {
        problems.push({ path, code: "audit.retention", message: `The hash \`${removal.hash}\` is removed twice.` });
      }
      removedSequences.add(removal.sequence);
      removed.set(removal.hash, removal.sequence);
    });
  });
  for (const [hash, sequence] of removed) {
    if (events.some((event) => event.hash === hash)) {
      problems.push({
        path: "/retention",
        code: "audit.retention",
        message: `Sequence ${sequence} is named as removed but its event is still present.`,
      });
    }
  }

  const present = new Set(events.map((event) => event.sequence));
  const highest = Math.max(...events.map((event) => event.sequence));
  for (let sequence = 0; sequence <= highest; sequence += 1) {
    if (!present.has(sequence) && !removedSequences.has(sequence)) {
      problems.push({
        path: `/events/${sequence}/sequence`,
        code: "audit.sequence",
        message: `Sequence ${sequence} is missing and no retention receipt names it.`,
      });
    }
  }

  events.forEach((event, index) => {
    const prior = index === 0 ? null : events[index - 1]!.hash;
    const priorSequence = index === 0 ? -1 : events[index - 1]!.sequence;
    if (event.previous === null) {
      if (event.sequence !== 0) {
        problems.push({
          path: `/events/${index}/previous`,
          code: "audit.chain",
          message: "Only the first event may have no previous event; a retained gap names the removed hash.",
        });
      }
      return;
    }
    if (event.previous === prior) return;
    const removedSequence = removed.get(event.previous);
    if (removedSequence !== undefined && removedSequence > priorSequence && removedSequence < event.sequence) return;
    problems.push({
      path: `/events/${index}/previous`,
      code: "audit.chain",
      message: `The previous hash must be event ${index === 0 ? "start" : index - 1}'s hash or a removed event named by a retention receipt.`,
    });
  });

  const retention = raw.retention === undefined
    ? undefined
    : raw.retention.map((receipt) => ({
      at: receipt.at,
      policy: redactText(receipt.policy),
      removed: receipt.removed.map((removal) => ({ sequence: removal.sequence, hash: removal.hash })),
    }));
  const id = auditIdOf(events, retention);
  if (raw.id !== undefined && raw.id !== id) {
    problems.push({
      path: "/id",
      code: "audit.id",
      message: `The ledger id does not match its content; expected \`${id}\`.`,
    });
  }
  if (problems.length > 0) return { problems };
  return {
    audit: { version: AUDIT_VERSION, id, events, ...(retention === undefined ? {} : { retention }) },
    problems,
  };
}

/** One event with every free-text field redacted and every reference checked. */
function canonicalEvent(raw: AuditEvent, index: number, problems: TraceProblem[]): Omit<AuditEvent, "hash"> {
  const path = `/events/${index}`;
  const goal = redactText(raw.task.goal.trim());
  if (goal === "") {
    problems.push({ path: `${path}/task/goal`, code: "audit.task", message: "A task goal cannot be empty." });
  }

  let actor: AuditActor | null = null;
  if (raw.actor !== null) {
    const agent = redactText(raw.actor.agent.trim());
    const client = redactText(raw.actor.client.trim());
    if (agent === "" || client === "") {
      problems.push({ path: `${path}/actor`, code: "audit.actor", message: "An actor needs a non-empty agent and client." });
    }
    actor = { agent, client };
  }

  let delegator: AuditEvent["delegator"] = null;
  if (raw.delegator !== null) {
    const id = redactText(raw.delegator.id.trim());
    const grant = redactText(raw.delegator.grant);
    const problem = referenceProblem(grant);
    if (problem !== undefined) {
      problems.push({ path: `${path}/delegator/grant`, code: "audit.reference", message: `The grant ${problem}.` });
    }
    if (id === "") {
      problems.push({ path: `${path}/delegator/id`, code: "audit.delegator", message: "A delegator needs an id." });
    }
    if (actor === null) {
      problems.push({
        path: `${path}/delegator`,
        code: "audit.delegator",
        message: "A delegated event names both the actor that acted and the identity it acted for.",
      });
    }
    delegator = { kind: raw.delegator.kind, id, grant };
  }

  const resource = referenceField(raw.resource, `${path}/resource`, "The resource", problems);
  const repository = referenceField(raw.repository, `${path}/repository`, "The repository", problems);
  const receipt = referenceField(raw.receipt, `${path}/receipt`, "The receipt", problems);
  const policy = redactText(raw.policy);
  const policyProblem = referenceProblem(policy);
  if (policyProblem !== undefined) {
    problems.push({ path: `${path}/policy`, code: "audit.reference", message: `The policy ${policyProblem}.` });
  }

  let reason: string | undefined;
  if (raw.reason !== undefined) {
    reason = redactText(raw.reason.trim());
    if (reason === "") {
      problems.push({ path: `${path}/reason`, code: "audit.reason", message: "A reason cannot be empty." });
    }
  }
  if ((raw.outcome === "denied" || raw.outcome === "failed") && reason === undefined) {
    problems.push({
      path: `${path}/reason`,
      code: "audit.reason",
      message: `A \`${raw.outcome}\` event needs a reason; state why, not what the model thought.`,
    });
  }

  return {
    version: AUDIT_VERSION,
    sequence: raw.sequence,
    previous: raw.previous,
    task: { id: raw.task.id, goal },
    ...(raw.session === undefined ? {} : { session: redactText(raw.session.trim()) }),
    actor,
    delegator,
    action: raw.action,
    capability: raw.capability,
    resource,
    repository,
    policy,
    snapshot: raw.snapshot,
    outcome: raw.outcome,
    receipt,
    ...(reason === undefined ? {} : { reason }),
    ...(raw.usage === undefined ? {} : { usage: usageOf(raw.usage) }),
    ...(raw.at === undefined ? {} : { at: raw.at }),
  };
}

/** A nullable reference, redacted and checked; `null` stays `null`. */
function referenceField(
  value: string | null,
  path: string,
  label: string,
  problems: TraceProblem[],
): string | null {
  if (value === null) return null;
  const safe = redactText(value);
  const problem = referenceProblem(safe);
  if (problem !== undefined) {
    problems.push({ path, code: "audit.reference", message: `${label} ${problem}.` });
  }
  return safe;
}

/** Usage in one fixed field order. */
function usageOf(usage: AuditUsage): AuditUsage {
  return {
    ...(usage.durationMs === undefined ? {} : { durationMs: usage.durationMs }),
    ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
    ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
    ...(usage.toolCalls === undefined ? {} : { toolCalls: usage.toolCalls }),
    ...(usage.cpuMs === undefined ? {} : { cpuMs: usage.cpuMs }),
    ...(usage.memoryBytes === undefined ? {} : { memoryBytes: usage.memoryBytes }),
  };
}

/** Appends safe, chained events to one ledger. */
export class AuditRecorder {
  private readonly events: AuditEvent[] = [];

  /** Appends one event, or throws {@link AuditRecordError} without changing the ledger. */
  append(request: AuditAppendRequest): AuditEvent {
    const raw: AuditEvent = {
      version: AUDIT_VERSION,
      sequence: this.events.length,
      previous: this.events.at(-1)?.hash ?? null,
      hash: "0".repeat(64),
      task: request.task,
      ...(request.session === undefined ? {} : { session: request.session }),
      actor: request.actor ?? null,
      delegator: request.delegator ?? null,
      action: request.action,
      capability: request.capability,
      resource: request.resource ?? null,
      repository: request.repository ?? null,
      policy: request.policy,
      snapshot: request.snapshot,
      outcome: request.outcome,
      receipt: request.receipt ?? null,
      ...(request.reason === undefined ? {} : { reason: request.reason }),
      ...(request.usage === undefined ? {} : { usage: request.usage }),
      ...(request.at === undefined ? {} : { at: request.at }),
    };
    const problems: TraceProblem[] = [];
    const canonical = canonicalEvent(raw, this.events.length, problems);
    if (problems.length > 0) throw new AuditRecordError(problems);
    const event: AuditEvent = { ...canonical, hash: auditEventHashOf(canonical) };
    const parsed = parseAudit({ version: AUDIT_VERSION, events: [...this.events, event] });
    if (parsed.audit === undefined) {
      throw new AuditRecordError(parsed.problems.map((problem) => ({
        ...problem,
        path: problem.path.replace(/^\/events\/\d+/, `/events/${this.events.length}`),
      })));
    }
    this.events.push(event);
    return event;
  }

  /** The finished, validated ledger. */
  document(): AuditDocument {
    const parsed = parseAudit({ version: AUDIT_VERSION, events: this.events });
    if (parsed.audit === undefined) throw new AuditRecordError(parsed.problems);
    return parsed.audit;
  }
}

/** Verifies a ledger's shape, hash chain, and id; `problems` is empty when it is intact. */
export function verifyAudit(value: unknown): { readonly ok: boolean; readonly id?: string; readonly problems: readonly TraceProblem[] } {
  const parsed = parseAudit(value);
  return {
    ok: parsed.audit !== undefined,
    ...(parsed.audit === undefined ? {} : { id: parsed.audit.id }),
    problems: parsed.problems,
  };
}

/** The direct actor, the delegated identity, and the task and session the operation belongs to. */
export function attributionOf(event: AuditEvent): AuditAttribution {
  return {
    task: { id: event.task.id, goal: event.task.goal },
    session: event.session ?? null,
    actor: event.actor === null ? null : { agent: event.actor.agent, client: event.actor.client },
    delegator: event.delegator === null
      ? null
      : { kind: event.delegator.kind, id: event.delegator.id, grant: event.delegator.grant },
    action: event.action,
  };
}

/** The events that match every field of the filter, in ledger order. */
export function queryAudit(audit: AuditDocument, filter: AuditFilter = {}): readonly AuditEvent[] {
  return audit.events.filter((event) => matchesAudit(event, filter));
}

/** True when one event matches every field of the filter. */function matchesAudit(event: AuditEvent, filter: AuditFilter): boolean {
  if (filter.actor !== undefined) {
    const agent = event.actor?.agent;
    const delegator = event.delegator?.id;
    if (agent !== filter.actor && delegator !== filter.actor) return false;
  }
  if (filter.task !== undefined) {
    const term = filter.task.trim().toLowerCase();
    if (event.task.id !== filter.task.trim() && (term === "" || !event.task.goal.toLowerCase().includes(term))) return false;
  }
  if (filter.repository !== undefined && event.repository !== filter.repository) return false;
  if (filter.outcome !== undefined && event.outcome !== filter.outcome) return false;
  if (filter.action !== undefined && event.action !== filter.action) return false;
  if (filter.since !== undefined && (event.at === undefined || event.at < filter.since)) return false;
  if (filter.until !== undefined && (event.at === undefined || event.at > filter.until)) return false;
  return true;
}

/** The filtered events as JSON: two-space indentation and one trailing line feed. */
export function auditJson(events: readonly AuditEvent[]): string {
  return `${JSON.stringify(events, null, 2)}\n`;
}

/** The filtered events as a Markdown table, in the same order as {@link auditJson}. */
export function auditMarkdown(events: readonly AuditEvent[]): string {
  const header = [
    "| # | at | actor | delegator | action | capability | repository | resource | outcome | receipt |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  const rows = events.map((event) => {
    const actor = event.actor === null ? "" : `${event.actor.agent} (${event.actor.client})`;
    const delegator = event.delegator === null ? "" : `${event.delegator.kind}/${event.delegator.id}`;
    return `| ${[
      String(event.sequence),
      event.at ?? "",
      actor,
      delegator,
      event.action,
      event.capability,
      event.repository ?? "",
      event.resource ?? "",
      event.outcome,
      event.receipt ?? "",
    ].map(cell).join(" | ")} |`;
  });
  return `${[...header, ...rows].join("\n")}\n`;
}

/** One Markdown table cell: a backslash or pipe cannot split it and a line break cannot end it. */
function cell(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ");
}

/** Exports a ledger's authorized projection, refusing anything that does not parse. */
export function exportAudit(value: unknown): AuditExport {
  const parsed = parseAudit(value);
  if (parsed.audit === undefined) throw new AuditExportError(parsed.problems);
  const audit = parsed.audit;
  const events = audit.events.map(exportEvent);
  const retention = audit.retention?.map(exportRetention);
  return {
    filename: `audit-${audit.id.slice(0, 12)}.json`,
    document: {
      version: audit.version,
      id: auditIdOf(events, retention),
      events,
      ...(retention === undefined ? {} : { retention }),
    },
  };
}

/** The exported ledger as text: two-space JSON and one trailing LF. */
export function exportAuditJson(exported: AuditExport): string {
  return `${JSON.stringify(exported.document, null, 2)}\n`;
}

/** One event's authorized fields, built field by field. */
function exportEvent(event: AuditEvent): AuditEvent {
  return {
    version: event.version,
    sequence: event.sequence,
    previous: event.previous,
    hash: event.hash,
    task: { id: event.task.id, goal: redactText(event.task.goal) },
    ...(event.session === undefined ? {} : { session: redactText(event.session) }),
    actor: event.actor === null
      ? null
      : { agent: redactText(event.actor.agent), client: redactText(event.actor.client) },
    delegator: event.delegator === null
      ? null
      : { kind: event.delegator.kind, id: redactText(event.delegator.id), grant: event.delegator.grant },
    action: event.action,
    capability: event.capability,
    resource: event.resource === null ? null : redactText(event.resource),
    repository: event.repository === null ? null : redactText(event.repository),
    policy: redactText(event.policy),
    snapshot: event.snapshot,
    outcome: event.outcome,
    receipt: event.receipt === null ? null : redactText(event.receipt),
    ...(event.reason === undefined ? {} : { reason: redactText(event.reason) }),
    ...(event.usage === undefined ? {} : { usage: usageOf(event.usage) }),
    ...(event.at === undefined ? {} : { at: event.at }),
  };
}

/** One retention receipt's authorized fields. */
function exportRetention(receipt: AuditRetention): AuditRetention {
  return {
    at: receipt.at,
    policy: redactText(receipt.policy),
    removed: receipt.removed.map((removal) => ({ sequence: removal.sequence, hash: removal.hash })),
  };
}

/**
 * Removes every event older than `before`, and adds a receipt that names each removed sequence and
 * hash. An event without `at` is kept: its age is unknown, so deleting it would be a guess.
 */
export function retainAudit(
  audit: AuditDocument,
  options: { readonly before: string; readonly policy: string; readonly at?: string },
): AuditRetentionResult {
  const removed: AuditRemoval[] = [];
  const events: AuditEvent[] = [];
  for (const event of audit.events) {
    if (event.at !== undefined && event.at < options.before) removed.push({ sequence: event.sequence, hash: event.hash });
    else events.push(event);
  }
  if (removed.length === 0) return { audit };
  if (events.length === 0) {
    throw new AuditRecordError([{
      path: "/events",
      code: "audit.retention",
      message: "Retention would remove every event; keep at least one, because a receipt cannot stand alone.",
    }]);
  }
  const receipt: AuditRetention = { at: options.at ?? options.before, policy: options.policy, removed };
  const retention = [...(audit.retention ?? []), receipt];
  const parsed = parseAudit({ version: AUDIT_VERSION, events, retention });
  if (parsed.audit === undefined) throw new AuditRecordError(parsed.problems);
  return { audit: parsed.audit, receipt };
}

/** Duration, provider tokens, tool calls, and resource use per task. */
export function auditUsage(audit: AuditDocument): AuditUsageReport {
  const byTask = new Map<string, MutableUsage>();
  const total = emptyUsage();
  for (const event of audit.events) {
    const key = event.task.id;
    let row = byTask.get(key);
    if (row === undefined) {
      row = { ...emptyUsage(), task: key };
      byTask.set(key, row);
    }
    addUsage(row, event);
    addUsage(total, event);
  }
  return {
    tasks: [...byTask.values()].map((row) => ({ task: row.task ?? "", ...finishUsage(row) })),
    total: finishUsage(total),
  };
}

/** One task's running sums and which measurements every operation reported. */
interface MutableUsage {
  readonly task?: string;
  readonly sums: Record<(typeof USAGE_KEYS)[number], number>;
  readonly known: Record<(typeof USAGE_KEYS)[number], boolean>;
  operations: number;
  receipts: number;
}

/** A row with every sum at zero and every measurement still known. */
function emptyUsage(): MutableUsage {
  return {
    sums: { durationMs: 0, inputTokens: 0, outputTokens: 0, toolCalls: 0, cpuMs: 0, memoryBytes: 0 },
    known: { durationMs: true, inputTokens: true, outputTokens: true, toolCalls: true, cpuMs: true, memoryBytes: true },
    operations: 0,
    receipts: 0,
  };
}

/** Adds one event; an absent measurement makes that total unknown for the whole row. */
function addUsage(row: MutableUsage, event: AuditEvent): void {
  row.operations += 1;
  if (event.receipt !== null) row.receipts += 1;
  for (const key of USAGE_KEYS) {
    const value = event.usage?.[key];
    if (value === undefined) row.known[key] = false;
    else row.sums[key] += value;
  }
}

/** Turns one running row into its public shape; an unknown measurement is `null`, never zero. */
function finishUsage(row: MutableUsage): Omit<AuditTaskUsage, "task"> {
  return {
    durationMs: row.known.durationMs ? row.sums.durationMs : null,
    inputTokens: row.known.inputTokens ? row.sums.inputTokens : null,
    outputTokens: row.known.outputTokens ? row.sums.outputTokens : null,
    toolCalls: row.known.toolCalls ? row.sums.toolCalls : null,
    cpuMs: row.known.cpuMs ? row.sums.cpuMs : null,
    memoryBytes: row.known.memoryBytes ? row.sums.memoryBytes : null,
    operations: row.operations,
    receipts: row.receipts,
  };
}

/**
 * Local, machine-readable alerts for denial, failure, and budget breach. A ledger with a retention
 * receipt, or a budget whose measurement is unknown, reports `unknown`; silence is never `ok` when
 * the data cannot prove it. No export state ever turns an alert into a recovery.
 */
export function auditAlerts(audit: AuditDocument, rules: AuditAlertRules = {}): AuditAlertReport {
  const alerts: AuditAlert[] = [];
  for (const event of audit.events) {
    if (event.outcome === "denied") {
      alerts.push({
        code: "policy.denied",
        sequence: event.sequence,
        task: event.task.id,
        message: `${event.action} of ${event.resource ?? "an unnamed resource"} was denied by ${event.policy}.`,
      });
    }
    if (event.outcome === "failed") {
      alerts.push({
        code: "operation.failed",
        sequence: event.sequence,
        task: event.task.id,
        message: `${event.action} of ${event.resource ?? "an unnamed resource"} failed.`,
      });
    }
  }

  const unknown: string[] = [];
  if (
    rules.maxDurationMs !== undefined ||
    rules.maxInputTokens !== undefined ||
    rules.maxOutputTokens !== undefined ||
    rules.maxToolCalls !== undefined
  ) {
    const usage = auditUsage(audit);
    for (const row of usage.tasks) {
      if (rules.maxDurationMs !== undefined) {
        if (row.durationMs === null) unknown.push(`usage.duration:${row.task}`);
        else if (row.durationMs > rules.maxDurationMs) {
          alerts.push({
            code: "budget.duration",
            sequence: null,
            task: row.task,
            message: `${row.durationMs} ms exceeds the ${rules.maxDurationMs} ms budget.`,
          });
        }
      }
      if (rules.maxToolCalls !== undefined) {
        if (row.toolCalls === null) unknown.push(`usage.toolCalls:${row.task}`);
        else if (row.toolCalls > rules.maxToolCalls) {
          alerts.push({
            code: "budget.toolCalls",
            sequence: null,
            task: row.task,
            message: `${row.toolCalls} tool calls exceed the ${rules.maxToolCalls} budget.`,
          });
        }
      }
      if (rules.maxInputTokens !== undefined) {
        if (row.inputTokens === null) unknown.push(`usage.inputTokens:${row.task}`);
        else if (row.inputTokens > rules.maxInputTokens) {
          alerts.push({
            code: "budget.tokens",
            sequence: null,
            task: row.task,
            message: `${row.inputTokens} input tokens exceed the ${rules.maxInputTokens} budget.`,
          });
        }
      }
      if (rules.maxOutputTokens !== undefined) {
        if (row.outputTokens === null) unknown.push(`usage.outputTokens:${row.task}`);
        else if (row.outputTokens > rules.maxOutputTokens) {
          alerts.push({
            code: "budget.tokens",
            sequence: null,
            task: row.task,
            message: `${row.outputTokens} output tokens exceed the ${rules.maxOutputTokens} budget.`,
          });
        }
      }
    }
  }

  if (audit.retention !== undefined && audit.retention.length > 0) unknown.push("retention.removed");
  const status = alerts.length > 0 ? "alert" : unknown.length > 0 ? "unknown" : "ok";
  return { status, alerts, unknown, events: audit.events.length };
}

/** Compares by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Translates ajv findings into stable audit codes and sentences, collapsing oneOf branches. */
function problemsFromAjv(errors: readonly ErrorObject[]): readonly TraceProblem[] {
  const branchPaths = new Set(errors.filter((error) => error.keyword === "oneOf").map((error) => error.instancePath));
  return errors
    .filter(
      (error) =>
        error.keyword === "oneOf" ||
        ![...branchPaths].some((path) => error.instancePath === path || error.instancePath.startsWith(`${path}/`)),
    )
    .map((error) => problemFromAjv(error));
}

/** One ajv finding as an audit problem. */
function problemFromAjv(error: ErrorObject): TraceProblem {
  const path = error.instancePath;
  switch (error.keyword) {
    case "required": {
      const key = String(error.params.missingProperty ?? "");
      return { path, code: "audit.missing", message: `Missing required field \`${key}\` at \`${path || "/"}\`.` };
    }
    case "additionalProperties": {
      const key = String(error.params.additionalProperty ?? "");
      const allowed = Object.keys((error.parentSchema?.properties ?? {}) as Record<string, unknown>).sort(byCodePoint);
      return {
        path: `${path}/${key}`,
        code: "audit.unknown-key",
        message: `Unknown field \`${key}\`. Use one of: ${allowed.map((name) => `\`${name}\``).join(", ")}.`,
      };
    }
    case "oneOf":
      return { path, code: "audit.shape", message: `\`${path || "/"}\` must be a string reference or null.` };
    case "enum": {
      const allowed = ((error.params as { readonly allowedValues?: readonly unknown[] }).allowedValues ?? []).map(String);
      return {
        path,
        code: "audit.enum",
        message: `\`${path || "/"}\` must be one of: ${allowed.map((value) => `\`${value}\``).join(", ")}.`,
      };
    }
    case "type":
      return { path, code: "audit.type", message: `\`${path || "/"}\` must be ${String(error.params.type)}.` };
    case "const":
      return { path, code: "audit.version", message: "Only audit version 1 exists; set `version` to 1." };
    default:
      return { path, code: "audit.shape", message: `\`${path || "/"}\` ${error.message ?? "is invalid"}.` };
  }
}
