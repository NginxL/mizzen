/**
 * Ask Docs: snapshot-bound answers with block-level citations through an external provider.
 *
 * The engine owns the evidence: it indexes the same built page content that the HTML and Markdown twins are written
 * from, filters what a reader may see, and validates every citation before it counts as proof. The provider owns the
 * words: it is configured by an explicit, versioned contract and reached only through an injected transport, so the
 * normal build stays offline and holds no model code or credential value.
 */
import type { Block, Page, Site } from "../contracts/content.ts";
import type {
  InteractionCorrection,
  InteractionFeedback,
} from "../contracts/interaction.ts";
import type { AskRenderCitation, AskRenderProps, AskRenderState } from "../contracts/render.ts";
import type { SourcePos } from "../contracts/source.ts";
import type { VisibilityValue } from "../contracts/permissions.ts";
import { hashOf } from "../outputs/build-hash.ts";
import { visibleTo } from "../permissions/visibility.ts";
import { formatSpan } from "../source/spans.ts";

/** The version of the provider contract and the answer shape. A provider that declares another is refused. */
export const ASK_CONTRACT_VERSION = 1;

/** What a provider adapter can do. `stream` also allows {@link AskProvider.stream}. */
export type AskCapability = "answer" | "stream";

/** The model a provider calls, named by an adapter rather than embedded in this engine. */
export interface AskModel {
  readonly name: string;
  readonly version: string;
}

/**
 * Where the credential lives. A reference is never a credential: the engine records a name or a path and leaves the
 * value to the host, so no secret is stored beside a site or written to an answer.
 */
export type AskCredential =
  | { readonly kind: "none" }
  | { readonly kind: "env"; readonly name: string }
  | { readonly kind: "file"; readonly path: string };

/** One problem with a provider definition or a question, at a stable JSON Pointer. */
export interface AskProblem {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/** The public provider definition: what to call, with which model and credential reference, and what it can do. */
export interface AskProviderDefinition {
  readonly contractVersion: 1;
  readonly name: string;
  /** The explicit answer endpoint. There is no default host. */
  readonly endpoint: string;
  readonly model: AskModel;
  readonly credential: AskCredential;
  readonly capabilities: readonly AskCapability[];
}

/** One evidence item the provider may use, named the way a citation names it. */
export interface AskProviderContext {
  readonly id: string;
  readonly page: string;
  readonly url: string;
  readonly block: string;
  readonly span: string;
  readonly text: string;
}

/** One earlier turn the provider may see, already limited and pinned. */
export interface AskProviderHistoryTurn {
  readonly question: string;
  readonly answer: string;
}

/** What the engine sends a provider. Every field is explicit; the provider reads no site or credential itself. */
export interface AskProviderRequest {
  readonly contractVersion: 1;
  readonly model: AskModel;
  readonly query: string;
  readonly locale: string;
  readonly version: string;
  readonly snapshot: string;
  readonly context: readonly AskProviderContext[];
  readonly history: readonly AskProviderHistoryTurn[];
}

/** One citation a provider claims; the engine decides whether it is real before publishing it. */
export interface AskProviderCitation {
  readonly page: string;
  readonly block: string;
}

/** What a provider returns. Text is plain text or markup; the renderer escapes it, never trusts it. */
export interface AskProviderAnswer {
  readonly text: string;
  readonly citations: readonly AskProviderCitation[];
  readonly status?: "answered" | "unknown";
}

/** A configured provider: its public definition and the one operation the engine calls. */
export interface AskProvider {
  readonly definition: AskProviderDefinition;
  ask(request: AskProviderRequest): Promise<AskProviderAnswer>;
  stream?(request: AskProviderRequest): AsyncIterable<string>;
}

const PROVIDER_KEYS = new Set(["contractVersion", "name", "endpoint", "model", "credential", "capabilities"]);
const CAPABILITIES = new Set<AskCapability>(["answer", "stream"]);

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Reads a provider definition without inventing anything: a missing field, an unknown field (such as an inline
 * `apiKey`), or a credential value instead of a reference is refused at its path.
 */
export function parseAskProvider(value: unknown): { readonly provider?: AskProviderDefinition; readonly problems: readonly AskProblem[] } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { problems: [{ path: "", code: "ask.provider-not-object", message: "A provider must be a JSON object." }] };
  }
  const source = value as Record<string, unknown>;
  const problems: AskProblem[] = [];
  for (const key of Object.keys(source).sort()) {
    if (!PROVIDER_KEYS.has(key)) {
      problems.push({
        path: `/${key}`,
        code: "ask.provider-unknown-key",
        message: `A provider definition names only ${[...PROVIDER_KEYS].join(", ")}; a credential belongs in its reference.`,
      });
    }
  }
  if (source.contractVersion !== ASK_CONTRACT_VERSION) {
    problems.push({
      path: "/contractVersion",
      code: "ask.provider-version",
      message: `A provider must use contract version ${ASK_CONTRACT_VERSION}.`,
    });
  }
  if (!nonEmpty(source.name)) problems.push(problem("/name", "ask.provider-name", "A provider needs a name."));
  if (!nonEmpty(source.endpoint)) {
    problems.push(problem("/endpoint", "ask.provider-endpoint", "A provider needs its explicit answer endpoint."));
  } else if (!/^https?:\/\//.test(source.endpoint)) {
    problems.push(problem("/endpoint", "ask.provider-endpoint", "The endpoint must be an absolute http or https URL."));
  }
  if (typeof source.model !== "object" || source.model === null || Array.isArray(source.model)) {
    problems.push(problem("/model", "ask.provider-model", "A provider needs the model it calls."));
  } else {
    const model = source.model as Record<string, unknown>;
    if (!nonEmpty(model.name)) problems.push(problem("/model/name", "ask.provider-model", "A model needs a name."));
    if (!nonEmpty(model.version)) problems.push(problem("/model/version", "ask.provider-model", "A model needs a version."));
  }
  const credential = credentialOf(source.credential, problems);
  const capabilities = capabilitiesOf(source.capabilities, problems);
  if (problems.length > 0) return { problems };
  return {
    provider: {
      contractVersion: ASK_CONTRACT_VERSION,
      name: source.name as string,
      endpoint: source.endpoint as string,
      model: { name: (source.model as AskModel).name, version: (source.model as AskModel).version },
      credential: credential!,
      capabilities: capabilities!,
    },
    problems: [],
  };
}

function problem(path: string, code: string, message: string): AskProblem {
  return { path, code, message };
}

function credentialOf(value: unknown, problems: AskProblem[]): AskCredential | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    problems.push(problem("/credential", "ask.provider-credential", "A provider needs a credential reference, such as { kind: \"none\" }."));
    return undefined;
  }
  const credential = value as Record<string, unknown>;
  const keys = Object.keys(credential).sort();
  if (credential.kind === "none") {
    if (keys.length !== 1) problems.push(problem("/credential", "ask.provider-credential", "A `none` credential has no other fields."));
    return { kind: "none" };
  }
  if (credential.kind === "env" || credential.kind === "file") {
    const field = credential.kind === "env" ? "name" : "path";
    if (keys.length !== 2 || !nonEmpty(credential[field])) {
      problems.push(problem(`/credential/${field}`, "ask.provider-credential", `A \`${credential.kind}\` credential needs its ${field}.`));
      return undefined;
    }
    return credential.kind === "env"
      ? { kind: "env", name: credential.name as string }
      : { kind: "file", path: credential.path as string };
  }
  problems.push(problem("/credential/kind", "ask.provider-credential", "A credential kind is `none`, `env`, or `file`; a value is never written here."));
  return undefined;
}

function capabilitiesOf(value: unknown, problems: AskProblem[]): readonly AskCapability[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    problems.push(problem("/capabilities", "ask.provider-capabilities", "A provider names at least one capability."));
    return undefined;
  }
  const seen: AskCapability[] = [];
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== "string" || !CAPABILITIES.has(entry as AskCapability)) {
      problems.push(problem(`/capabilities/${index}`, "ask.provider-capabilities", "A capability is `answer` or `stream`."));
      continue;
    }
    if (seen.includes(entry as AskCapability)) {
      problems.push(problem(`/capabilities/${index}`, "ask.provider-capabilities", "A capability appears once."));
      continue;
    }
    seen.push(entry as AskCapability);
  }
  if (!seen.includes("answer")) {
    problems.push(problem("/capabilities", "ask.provider-capabilities", "A provider must declare `answer`; `stream` adds the stream operation."));
  }
  return problems.length === 0 ? seen : undefined;
}

/** Binds a validated definition to its transport. The transport is the only place model code or a secret can live. */
export function createAskProvider(
  definition: unknown,
  transport: {
    ask(request: AskProviderRequest): Promise<AskProviderAnswer>;
    stream?(request: AskProviderRequest): AsyncIterable<string>;
  },
): { readonly provider?: AskProvider; readonly problems: readonly AskProblem[] } {
  const parsed = parseAskProvider(definition);
  if (parsed.provider === undefined) return { problems: parsed.problems };
  return {
    provider: {
      definition: parsed.provider,
      ask: (request) => transport.ask(request),
      ...(transport.stream === undefined ? {} : { stream: (request: AskProviderRequest) => transport.stream!(request) }),
    },
    problems: [],
  };
}

/** One indexed block: the evidence a citation can name and the text retrieval scores. */
export interface AskEvidenceItem {
  /** `<page source>#<block id>`: unique within the index. */
  readonly id: string;
  readonly snapshot: string;
  /** The page's source path, the stable page identity a citation uses. */
  readonly page: string;
  readonly url: string;
  readonly title: string;
  readonly block: string;
  /** The exact source span, `path:line:column-endLine:endColumn`. */
  readonly span: string;
  readonly source: SourcePos;
  readonly text: string;
  readonly lang: string;
  readonly visibility: VisibilityValue;
}

/** The retrievable evidence of one build, pinned to its snapshot and site version. */
export interface AskIndex {
  readonly version: 1;
  readonly snapshot: string;
  readonly siteVersion: string;
  readonly locale: string;
  readonly items: readonly AskEvidenceItem[];
}

/** How an index is named: the build's snapshot hash, the site version label, and the default locale. */
export interface AskIndexOptions {
  readonly snapshot?: string;
  readonly version?: string;
  readonly locale?: string;
}

/**
 * The content identity of a site model: one line per page from its source path and the hashes of the HTML and
 * Markdown twins, in page order. The index, both twins, and every citation carry this same value.
 */
export function contentSnapshot(site: Site): string {
  const lines = site.pages
    .map((page) => `${page.source.file}\0${hashOf(page.html)}\0${hashOf(page.markdown)}\n`)
    .join("");
  return hashOf(lines);
}

/** Indexes every block of every page, with the metadata a citation and a reader need. */
export function buildAskIndex(site: Site, options: AskIndexOptions = {}): AskIndex {
  const snapshot = options.snapshot ?? contentSnapshot(site);
  const siteVersion = options.version ?? "current";
  const locale = options.locale ?? site.config.lang;
  const items: AskEvidenceItem[] = [];
  for (const page of site.pages) {
    const blocks = page.blocks ?? [];
    if (blocks.length === 0) {
      items.push({
        id: `${page.source.file}#page`,
        snapshot,
        page: page.source.file,
        url: page.url,
        title: page.title,
        block: "page",
        span: formatSpan(page.source),
        source: page.source,
        text: `${page.title}\n${page.markdown.trim()}`,
        lang: page.lang,
        visibility: page.visibility ?? "public",
      });
      continue;
    }
    for (const block of blocks) {
      items.push({
        id: `${page.source.file}#${block.id}`,
        snapshot,
        page: page.source.file,
        url: page.url,
        title: page.title,
        block: block.id,
        span: formatSpan(block.pos),
        source: block.pos,
        text: `${page.title}\n${blockTextOf(page, block)}`,
        lang: page.lang,
        visibility: block.visibility ?? page.visibility ?? "public",
      });
    }
  }
  return { version: 1, snapshot, siteVersion, locale, items };
}

/** The block's source text, read from the page's Markdown twin at the block's exact span. */
function blockTextOf(page: Page, block: Block): string {
  const lines = page.markdown.split("\n");
  const start = block.pos.line - page.source.line;
  const end = block.pos.endLine - page.source.line;
  if (start < 0 || end < start || end >= lines.length) return `${page.title} ${block.id}`;
  const text = start === end
    ? lines[start]!.slice(block.pos.column - 1, block.pos.endColumn)
    : [
        lines[start]!.slice(block.pos.column - 1),
        ...lines.slice(start + 1, end),
        lines[end]!.slice(0, block.pos.endColumn),
      ].join("\n");
  return text.trim() === "" ? `${page.title} ${block.id}` : text.trim();
}

/** One earlier turn. Its pins decide whether a later question may reuse it. */
export interface AskHistoryTurn {
  readonly question: string;
  readonly answer: string;
  readonly locale: string;
  readonly version: string;
  readonly snapshot: string;
}

/** What a caller asks. Only `query` is required; the rest defaults to the index's own pins. */
export interface AskQuestion {
  readonly query: string;
  readonly locale?: string;
  readonly version?: string;
  readonly snapshot?: string;
  /** The verified audiences of the reader. Restricted evidence is filtered before any provider call. */
  readonly audience?: readonly string[];
  readonly history?: readonly AskHistoryTurn[];
  /** The most history the provider may see, in approximate tokens (four characters each). */
  readonly tokenBudget?: number;
}

/** One validated citation: the page, block, span, and snapshot a claim rests on. */
export interface AskCitation {
  readonly page: string;
  readonly url: string;
  readonly href: string;
  readonly block: string;
  readonly span: string;
  readonly snapshot: string;
}

/** A next place to check, used when the answer is unknown. Never names restricted evidence. */
export interface AskSuggestion {
  readonly title: string;
  readonly url: string;
  readonly page: string;
  readonly block: string;
}

/** Why an answer is unknown, or `null` for an answer. */
export type AskReason =
  | "no-evidence"
  | "snapshot-mismatch"
  | "version-mismatch"
  | "provider-unknown"
  | "provider-error"
  | "unsupported-answer"
  | "invalid-input"
  | null;

/** The stable public answer shape. Every field is always present, so a consumer reads one shape. */
export interface AskAnswer {
  readonly version: 1;
  readonly status: "answered" | "unknown";
  readonly answer: string;
  readonly citations: readonly AskCitation[];
  readonly evidence: "sufficient" | "insufficient";
  readonly reason: AskReason;
  readonly snapshot: string;
  readonly locale: string;
  readonly versionLabel: string;
  readonly suggestions: readonly AskSuggestion[];
  readonly problems: readonly AskProblem[];
  readonly context: { readonly tokens: number; readonly dropped: number };
}

/** One line a host may log. It never holds a question, an answer, or history. */
export interface AskLogEntry {
  readonly status: AskAnswer["status"];
  readonly reason: AskReason;
  readonly snapshot: string;
  readonly locale: string;
  readonly version: string;
}

/** Host policy around a question: logging is opt-in, and its opt-in never logs the question itself. */
export interface AskOptions {
  readonly log?: (entry: AskLogEntry) => void;
  readonly logConsent?: boolean;
}

/** How many evidence items one provider call may see. */
const MAX_CONTEXT_ITEMS = 6;
/** The default history budget, in approximate tokens. */
const DEFAULT_TOKEN_BUDGET = 1200;

/**
 * Answers one question from the index. Validation, visibility, retrieval, and citation checks all happen before a
 * provider answer is published; when no evidence remains, the provider is not called at all.
 */
export async function askDocs(
  index: AskIndex,
  provider: AskProvider,
  question: AskQuestion,
  options: AskOptions = {},
): Promise<AskAnswer> {
  const query = typeof question.query === "string" ? question.query.trim() : "";
  const locale = question.locale ?? index.locale;
  const versionLabel = question.version ?? index.siteVersion;
  const snapshot = question.snapshot ?? index.snapshot;
  const emptyContext = { tokens: 0, dropped: 0 };

  if (query === "") {
    return unknown({ index, locale, versionLabel, snapshot, reason: "invalid-input", context: emptyContext, problems: [problem("/query", "ask.empty", "A question needs a non-empty query.")] });
  }
  if (snapshot !== index.snapshot) {
    return unknown({ index, locale, versionLabel, snapshot, reason: "snapshot-mismatch", context: emptyContext });
  }
  if (versionLabel !== index.siteVersion) {
    return unknown({ index, locale, versionLabel, snapshot, reason: "version-mismatch", context: emptyContext });
  }

  const reader = question.audience ?? [];
  const available = index.items.filter((item) => item.lang === locale && visibleTo(item.visibility, reader));
  const tokens = tokenize(query);
  const ranked = available
    .map((item) => ({ item, score: scoreOf(item, tokens) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))
    .map(({ item }) => item);

  if (ranked.length === 0) {
    return unknown({
      index,
      locale,
      versionLabel,
      snapshot,
      reason: "no-evidence",
      context: emptyContext,
      suggestions: suggestionsOf(available),
    });
  }

  const context = ranked.slice(0, MAX_CONTEXT_ITEMS);
  const history = historyOf(question.history ?? [], { locale, version: versionLabel, snapshot }, question.tokenBudget ?? DEFAULT_TOKEN_BUDGET);
  const request: AskProviderRequest = {
    contractVersion: ASK_CONTRACT_VERSION,
    model: provider.definition.model,
    query: redactSecrets(query),
    locale,
    version: versionLabel,
    snapshot,
    context: context.map((item) => ({
      id: item.id,
      page: item.page,
      url: item.url,
      block: item.block,
      span: item.span,
      text: redactSecrets(item.text),
    })),
    history: history.turns.map((turn) => ({ question: redactSecrets(turn.question), answer: redactSecrets(turn.answer) })),
  };

  let providerAnswer: AskProviderAnswer;
  try {
    providerAnswer = await provider.ask(request);
  } catch {
    log(options, { status: "unknown", reason: "provider-error", snapshot, locale, version: versionLabel });
    return unknown({ index, locale, versionLabel, snapshot, reason: "provider-error", context: { tokens: history.tokens, dropped: history.dropped }, suggestions: suggestionsOf(context) });
  }

  if (providerAnswer.status === "unknown" || providerAnswer.text.trim() === "") {
    log(options, { status: "unknown", reason: "provider-unknown", snapshot, locale, version: versionLabel });
    return unknown({ index, locale, versionLabel, snapshot, reason: "provider-unknown", context: { tokens: history.tokens, dropped: history.dropped }, suggestions: suggestionsOf(context) });
  }

  const citations = citationsOf(providerAnswer.citations, index, context, locale, reader);
  if (citations.length === 0) {
    log(options, { status: "unknown", reason: "unsupported-answer", snapshot, locale, version: versionLabel });
    return unknown({ index, locale, versionLabel, snapshot, reason: "unsupported-answer", context: { tokens: history.tokens, dropped: history.dropped }, suggestions: suggestionsOf(context) });
  }

  log(options, { status: "answered", reason: null, snapshot, locale, version: versionLabel });
  return {
    version: 1,
    status: "answered",
    answer: providerAnswer.text,
    citations,
    evidence: "sufficient",
    reason: null,
    snapshot,
    locale,
    versionLabel,
    suggestions: [],
    problems: [],
    context: { tokens: history.tokens, dropped: history.dropped },
  };
}

interface UnknownInput {
  readonly index: AskIndex;
  readonly locale: string;
  readonly versionLabel: string;
  readonly snapshot: string;
  readonly reason: Exclude<AskReason, null>;
  readonly context: { readonly tokens: number; readonly dropped: number };
  readonly suggestions?: readonly AskSuggestion[];
  readonly problems?: readonly AskProblem[];
}

function unknown(input: UnknownInput): AskAnswer {
  return {
    version: 1,
    status: "unknown",
    answer: "",
    citations: [],
    evidence: "insufficient",
    reason: input.reason,
    snapshot: input.snapshot,
    locale: input.locale,
    versionLabel: input.versionLabel,
    suggestions: input.suggestions ?? [],
    problems: input.problems ?? [],
    context: input.context,
  };
}

/** Only a citation that names a real, visible block at this snapshot is proof; everything else is dropped. */
function citationsOf(
  claimed: readonly AskProviderCitation[],
  index: AskIndex,
  context: readonly AskEvidenceItem[],
  locale: string,
  reader: readonly string[],
): readonly AskCitation[] {
  const byId = new Map(index.items.map((item) => [`${item.page}#${item.block}`, item]));
  const citations: AskCitation[] = [];
  for (const claim of claimed) {
    if (typeof claim.page !== "string" || typeof claim.block !== "string") continue;
    const key = `${claim.page}#${claim.block}`;
    if (citations.some((citation) => `${citation.page}#${citation.block}` === key)) continue;
    const item = byId.get(key);
    if (item === undefined) continue;
    if (item.snapshot !== index.snapshot || item.lang !== locale) continue;
    if (!visibleTo(item.visibility, reader)) continue;
    if (!context.some((candidate) => candidate.id === item.id) && !index.items.includes(item)) continue;
    citations.push({
      page: item.page,
      url: item.url,
      href: item.block === "page" ? item.url : `${item.url}#${item.block}`,
      block: item.block,
      span: item.span,
      snapshot: item.snapshot,
    });
  }
  return citations;
}

/** The first few visible places a reader can check next, in index order, with one suggestion per page. */
function suggestionsOf(items: readonly AskEvidenceItem[]): readonly AskSuggestion[] {
  const seen = new Set<string>();
  const suggestions: AskSuggestion[] = [];
  for (const item of items) {
    if (seen.has(item.page)) continue;
    seen.add(item.page);
    suggestions.push({ title: item.title, url: item.url, page: item.page, block: item.block });
    if (suggestions.length === 3) break;
  }
  return suggestions;
}

function tokenize(text: string): readonly string[] {
  return [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((token) => token !== ""))];
}

function scoreOf(item: AskEvidenceItem, tokens: readonly string[]): number {
  const title = item.title.toLowerCase();
  const text = item.text.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (title.includes(token)) score += 3;
    else if (text.includes(token)) score += 1;
  }
  return score;
}

/** Approximate tokens: four characters each, rounded up. The same count is reported and enforced. */
function tokensOf(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * The history a provider may see: only turns pinned to this locale, version, and snapshot, newest first under the
 * budget, then restored to chronological order. A turn from another pin is dropped, never silently mixed in.
 */
function historyOf(
  history: readonly AskHistoryTurn[],
  pins: { readonly locale: string; readonly version: string; readonly snapshot: string },
  budget: number,
): { readonly turns: readonly AskHistoryTurn[]; readonly tokens: number; readonly dropped: number } {
  const pinned = history.filter(
    (turn) => turn.locale === pins.locale && turn.version === pins.version && turn.snapshot === pins.snapshot,
  );
  const kept: AskHistoryTurn[] = [];
  let tokens = 0;
  for (let index = pinned.length - 1; index >= 0; index--) {
    const turn = pinned[index]!;
    const cost = tokensOf(turn.question) + tokensOf(turn.answer);
    if (tokens + cost > budget) break;
    kept.unshift(turn);
    tokens += cost;
  }
  return { turns: kept, tokens, dropped: history.length - kept.length };
}

/** Secret shapes redacted from provider input before it leaves the process. */
const SECRET_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[redacted]"],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "$1_[redacted]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted]"],
  [/(Bearer\s+)[A-Za-z0-9._~+/-]{8,}/gi, "$1[redacted]"],
  [/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi, "$1[redacted]"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[redacted]"],
];

/** Replaces credential-shaped text with a fixed placeholder; the value is never shortened or quoted. */
export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
}

function log(options: AskOptions, entry: AskLogEntry): void {
  if (options.logConsent === true && options.log !== undefined) options.log(entry);
}

/** One expected outcome in an offline evaluation. */
export interface AskEvalCase {
  readonly id: string;
  readonly question: AskQuestion;
  readonly expect: {
    readonly status: "answered" | "unknown";
    /** The `page#block` identifiers the answer must cite, when it should be answered. */
    readonly blocks?: readonly string[];
  };
}

/** A deterministic suite run against a fake provider, with no network access. */
export interface AskEvalSuite {
  readonly version: 1;
  readonly cases: readonly AskEvalCase[];
}

/** One case's result and why it failed, in a fixed order. */
export interface AskEvalCaseResult {
  readonly id: string;
  readonly passed: boolean;
  readonly status: AskAnswer["status"];
  readonly reasons: readonly string[];
}

/** The evaluation report: every case, and whether all of them passed. */
export interface AskEvalReport {
  readonly version: 1;
  readonly snapshot: string;
  readonly passed: boolean;
  readonly cases: readonly AskEvalCaseResult[];
}

/** Runs every case. A plausible answer that cites the wrong block fails, because the citation is the proof. */
export async function evaluateAsk(
  index: AskIndex,
  provider: AskProvider,
  suite: AskEvalSuite,
): Promise<AskEvalReport> {
  const results: AskEvalCaseResult[] = [];
  for (const item of suite.cases) {
    const answer = await askDocs(index, provider, { snapshot: index.snapshot, version: index.siteVersion, ...item.question });
    const reasons: string[] = [];
    if (answer.status !== item.expect.status) {
      reasons.push(`expected ${item.expect.status}, got ${answer.status}${answer.reason === null ? "" : ` (${answer.reason})`}`);
    }
    const cited = new Set(answer.citations.map((citation) => `${citation.page}#${citation.block}`));
    for (const block of item.expect.blocks ?? []) {
      if (!cited.has(block)) reasons.push(`missing citation ${block}`);
    }
    for (const block of cited) {
      if (item.expect.blocks !== undefined && !item.expect.blocks.includes(block)) reasons.push(`unexpected citation ${block}`);
    }
    results.push({ id: item.id, passed: reasons.length === 0, status: answer.status, reasons });
  }
  return { version: 1, snapshot: index.snapshot, passed: results.every((result) => result.passed), cases: results };
}

/** What a person judged about one answer. */
export type AskFeedbackKind = "answer" | "unknown" | "correction";

/** One feedback submission. `consent` is the only way the raw question is included. */
export interface AskFeedbackInput {
  readonly kind: AskFeedbackKind;
  readonly principal: string;
  readonly consent?: boolean;
  readonly question?: string;
  readonly note?: string;
  readonly correction?: InteractionCorrection;
}

/** The 0.2.8 signal plus the question only when the person allowed it. */
export interface AskFeedbackRecord {
  readonly version: 1;
  readonly signal: InteractionFeedback;
  readonly question?: string;
}

/**
 * Maps an answer, an unknown, or a correction onto the existing feedback signal. The record names the snapshot and
 * the cited block as its evidence; the raw question is present only with explicit consent.
 */
export function askFeedback(result: AskAnswer, input: AskFeedbackInput): AskFeedbackRecord {
  const correction = input.kind === "correction" ? input.correction : undefined;
  if (input.kind === "correction" && correction === undefined) {
    throw new TypeError("ask-feedback: a correction needs its field, value, and reason.");
  }
  const outcome: InteractionFeedback["outcome"] =
    input.kind === "answer" ? "accepted" : input.kind === "unknown" ? "rejected" : "modified";
  const first = result.citations[0];
  const evidence = first === undefined
    ? `ask:${result.snapshot}`
    : `ask:${result.snapshot}:${first.page}#${first.block}`;
  const signal: InteractionFeedback = {
    outcome,
    taskId: `ask:${result.snapshot}`,
    evidence,
    principal: input.principal,
    ...(input.note === undefined ? {} : { note: input.note }),
    ...(correction === undefined ? {} : { corrections: [correction] }),
  };
  return {
    version: 1,
    signal,
    ...(input.consent === true && input.question !== undefined ? { question: input.question } : {}),
  };
}

/** Escapes text so provider markup is shown as text, never executed or parsed as document structure. */
export function escapeAskText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Builds the renderer props for any state; provider text is escaped before it can reach HTML. */
export function askRender(input: {
  readonly question: string;
  readonly state: AskRenderState;
  readonly result?: AskAnswer;
  readonly error?: string;
}): AskRenderProps {
  const citations: AskRenderCitation[] = input.state === "answer" || input.state === "unknown"
    ? (input.result?.citations ?? []).map((citation) => ({
        page: citation.page,
        block: citation.block,
        span: citation.span,
        url: citation.href,
        label: citation.block,
      }))
    : [];
  const suggestions = input.state === "unknown" ? (input.result?.suggestions ?? []).map((item) => item.title) : [];
  return {
    state: input.state,
    question: input.question,
    answerHtml: input.state === "answer" ? escapeAskText(input.result?.answer ?? "") : "",
    citations,
    suggestions,
    error: input.state === "error" ? input.error ?? "The answer service failed." : null,
  };
}
