/**
 * The Multi-repository Trust Map (#1660, #1663): one private map and one filtered public map over two namespaced
 * repository bundles of knowledge, evidence, verification, and unknowns.
 *
 * Every entry is identified as `namespace/id`, so two repositories may name the same local page without colliding. A
 * duplicate namespace is refused. The public variant drops a restricted repository and an unpublished entry whole,
 * before any title, span, scope, unknown, or check is rendered; only the withheld counts stay.
 *
 * Evidence is read by the versioned evidence vocabulary against each repository's own snapshot. An entry is
 * `verified` only when at least one record is cited, every cited record is verified, and every recorded check passed.
 * Missing evidence never upgrades an entry: no record and no check stays `unknown`, and a declared `unknown` or
 * `unsupported` knowledge status is never upgraded by evidence.
 *
 * Building is synchronous and reads no file, network, clock, or environment.
 */
import type { EvidenceEntryInput, EvidenceRecord } from "../contracts/evidence.ts";
import type { KnowledgeScope, KnowledgeScopeKind, KnowledgeStatus } from "../contracts/knowledge.ts";
import type {
  OrganizationTrustMap,
  OrganizationTrustMapInput,
  OrganizationTrustMapProblem,
  OrganizationTrustMapResult,
  TrustMapCitation,
  TrustMapCounts,
  TrustMapEntry,
  TrustMapEntryInput,
  TrustMapRepository,
  TrustMapRepositoryInput,
  TrustMapStatus,
  TrustMapUnknownReport,
  TrustMapVariant,
} from "../contracts/organization-trust-map.ts";
import type { SourcePos } from "../contracts/source.ts";
import type { VerificationCheckStatus } from "../contracts/verification.ts";
import { canonicalJson } from "../data/canonical.ts";
import { checkAsOf } from "../dates/as-of.ts";
import { readEvidenceVocabulary } from "../evidence/vocabulary.ts";
import { formatSpan } from "../source/spans.ts";

/** The only input version this release reads. */
const VERSION = 1;

/** The keys version 1 names; anything else is refused instead of guessed. */
const INPUT_KEYS = ["version", "asOf", "maxAgeDays", "public", "repositories", "evidence"] as const;

/** The knowledge statuses version 1 names. */
const KNOWLEDGE: readonly KnowledgeStatus[] = ["unknown", "unsupported", "unverified", "not-applicable", "out-of-scope"];

/** The scope kinds version 1 names. */
const SCOPE_KINDS: readonly KnowledgeScopeKind[] = ["surface", "behavior", "platform", "version"];

/** The verification statuses version 1 names. */
const VERIFICATION_STATUSES: readonly VerificationCheckStatus[] = ["passed", "failed", "timed-out", "rejected", "unrun"];

/** An object with string keys. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A non-empty string. */
function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** A list of non-empty strings. */
function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => nonEmpty(entry));
}

/** Sorts by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A repository-relative path with forward slashes and no empty, `.`, or `..` segment. */
function relativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** A valid inclusive source position in a repository-relative file. */
function validSourcePos(value: unknown): value is SourcePos {
  if (!isRecord(value) || typeof value.file !== "string" || !relativePath(value.file)) return false;
  const numbers = [value.line, value.column, value.endLine, value.endColumn];
  if (!numbers.every((entry) => Number.isInteger(entry) && (entry as number) >= 1)) return false;
  return (value.endLine as number) > (value.line as number)
    || ((value.endLine as number) === (value.line as number) && (value.endColumn as number) >= (value.column as number));
}

/** A credential-free `https:` origin, the only evidence source a public map may print. */
function publicOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

/** One problem, with a JSON Pointer and a sentence that says what to write instead. */
function problem(path: string, code: string, message: string, pos?: SourcePos): OrganizationTrustMapProblem {
  return { path, code, message, ...(pos === undefined ? {} : { pos }) };
}

/** The qualified identity of one entry. */
function qualified(namespace: string, id: string): string {
  return `${namespace}/${id}`;
}

/** The pointer of one repository field. */
function repoPath(index: number, field?: string): string {
  return `/repositories/${index}${field === undefined ? "" : `/${field}`}`;
}

/** The pointer of one entry field. */
function entryPath(repository: number, index: number, field?: string): string {
  return `${repoPath(repository, "entries")}/${index}${field === undefined ? "" : `/${field}`}`;
}

/** Problems with the whole input: version, day, freshness, public list, and array shapes. */
function topProblems(value: unknown): readonly OrganizationTrustMapProblem[] {
  if (!isRecord(value)) {
    return [problem("", "organization-trust-map.version", "The trust map input must be an object with version 1.")];
  }
  const problems: OrganizationTrustMapProblem[] = [];
  for (const key of Object.keys(value).sort(byCodePoint)) {
    if (!(INPUT_KEYS as readonly string[]).includes(key)) {
      problems.push(problem(`/${key}`, "organization-trust-map.unknown-key", `\`${key}\` is not a field version 1 names; remove it.`));
    }
  }
  if (value.version !== VERSION) {
    problems.push(problem("/version", "organization-trust-map.version", "`version` must be 1, the only format this release reads."));
  }
  if (typeof value.asOf !== "string") {
    problems.push(problem("/asOf", "organization-trust-map.as-of", "`asOf` must be a single day written as YYYY-MM-DD."));
  } else {
    const message = checkAsOf(value.asOf);
    if (message !== undefined) problems.push(problem("/asOf", "organization-trust-map.as-of", message));
  }
  if (!Number.isInteger(value.maxAgeDays) || (value.maxAgeDays as number) < 0) {
    problems.push(problem("/maxAgeDays", "organization-trust-map.max-age", "`maxAgeDays` must be a whole number of days, zero or more."));
  }
  if (!Array.isArray(value.public) || !value.public.every(nonEmpty)) {
    problems.push(problem("/public", "organization-trust-map.public", "`public` must be a list of non-empty qualified entry ids."));
  }
  if (!Array.isArray(value.repositories)) {
    problems.push(problem("/repositories", "organization-trust-map.repositories", "`repositories` must be a list of exactly two repository bundles."));
  } else if (value.repositories.length !== 2) {
    problems.push(problem("/repositories", "organization-trust-map.repositories", "The map combines exactly two repositories; write two bundles."));
  }
  if (!Array.isArray(value.evidence)) {
    problems.push(problem("/evidence", "organization-trust-map.evidence", "`evidence` must be a list of evidence entries."));
  }
  return problems;
}

/** Problems with the two repository bundles, including the one namespace collision the format forbids. */
function repositoryProblems(repositories: readonly unknown[]): readonly OrganizationTrustMapProblem[] {
  const problems: OrganizationTrustMapProblem[] = [];
  const namespaces = new Map<string, number>();
  for (let index = 0; index < repositories.length; index += 1) {
    const repository = repositories[index];
    if (!isRecord(repository)) {
      problems.push(problem(repoPath(index), "organization-trust-map.repository", "A repository must be an object with a namespace, title, and snapshot."));
      continue;
    }
    if (!nonEmpty(repository.namespace) || repository.namespace.includes("/") || /\s/u.test(repository.namespace)) {
      problems.push(problem(repoPath(index, "namespace"), "organization-trust-map.namespace", "A namespace must be non-empty and free of `/` and whitespace."));
    } else {
      const earlier = namespaces.get(repository.namespace);
      if (earlier !== undefined) {
        problems.push(problem(repoPath(index, "namespace"), "organization-trust-map.duplicate-namespace", `Namespace "${repository.namespace}" is already used by repository ${earlier}; two repositories cannot merge into one namespace.`));
      } else {
        namespaces.set(repository.namespace, index);
      }
    }
    if (!nonEmpty(repository.title)) {
      problems.push(problem(repoPath(index, "title"), "organization-trust-map.repository", "A repository needs a non-empty title."));
    }
    if (!nonEmpty(repository.snapshot)) {
      problems.push(problem(repoPath(index, "snapshot"), "organization-trust-map.snapshot", "A repository needs a non-empty snapshot id to read its evidence against."));
    }
    if (repository.public !== undefined && typeof repository.public !== "boolean") {
      problems.push(problem(repoPath(index, "public"), "organization-trust-map.repository", "`public` must be `true` or `false` when it is written."));
    }
    if (!Array.isArray(repository.entries)) {
      problems.push(problem(repoPath(index, "entries"), "organization-trust-map.entry", "`entries` must be a list of entries."));
      continue;
    }
    const ids = new Map<string, number>();
    for (let entry = 0; entry < repository.entries.length; entry += 1) {
      const raw = repository.entries[entry];
      if (!isRecord(raw)) {
        problems.push(problem(entryPath(index, entry), "organization-trust-map.entry", "An entry must be an object with an id, title, source, knowledge, scope, and evidence."));
        continue;
      }
      problems.push(...entryProblems(index, entry, raw));
      if (nonEmpty(raw.id)) {
        const earlier = ids.get(raw.id);
        if (earlier !== undefined) {
          problems.push(problem(entryPath(index, entry, "id"), "organization-trust-map.duplicate-entry", `Entry id "${raw.id}" is already used by entry ${earlier} of this repository; use one id once.`, validSourcePos(raw.source) ? raw.source : undefined));
        } else {
          ids.set(raw.id, entry);
        }
      }
    }
  }
  return problems;
}

/** Problems with one entry's shape, before any evidence is read. */
function entryProblems(repository: number, index: number, raw: Record<string, unknown>): readonly OrganizationTrustMapProblem[] {
  const problems: OrganizationTrustMapProblem[] = [];
  const pos = validSourcePos(raw.source) ? raw.source : undefined;
  if (!nonEmpty(raw.id)) {
    problems.push(problem(entryPath(repository, index, "id"), "organization-trust-map.entry", "An entry needs a non-empty local id."));
  }
  if (!nonEmpty(raw.title)) {
    problems.push(problem(entryPath(repository, index, "title"), "organization-trust-map.entry", "An entry needs a non-empty title."));
  }
  if (pos === undefined) {
    problems.push(problem(entryPath(repository, index, "source"), "organization-trust-map.source", "An entry source must be a repository-relative inclusive SourcePos."));
  }
  if (typeof raw.knowledge !== "string" || !(KNOWLEDGE as readonly string[]).includes(raw.knowledge)) {
    problems.push(problem(entryPath(repository, index, "knowledge"), "organization-trust-map.knowledge", `\`knowledge\` must be one of ${KNOWLEDGE.join(", ")}.`, pos));
  }
  if (!Array.isArray(raw.scope) || !raw.scope.every(validScope)) {
    problems.push(problem(entryPath(repository, index, "scope"), "organization-trust-map.scope", "`scope` must be a list of `{ kind, value }` limits with a known kind and non-empty value.", pos));
  }
  if (!isStringList(raw.evidence) || new Set(raw.evidence).size !== raw.evidence.length) {
    problems.push(problem(entryPath(repository, index, "evidence"), "organization-trust-map.evidence", "`evidence` must list distinct non-empty evidence ids.", pos));
  }
  if (raw.verification !== undefined) {
    if (!isRecord(raw.verification)) {
      problems.push(problem(entryPath(repository, index, "verification"), "organization-trust-map.verification", "`verification` must be `{ check, status }` with a non-empty check and a known status.", pos));
    } else {
      if (!nonEmpty(raw.verification.check)) {
        problems.push(problem(entryPath(repository, index, "verification/check"), "organization-trust-map.verification", "A verification needs a non-empty check id.", pos));
      }
      if (typeof raw.verification.status !== "string" || !(VERIFICATION_STATUSES as readonly string[]).includes(raw.verification.status)) {
        problems.push(problem(entryPath(repository, index, "verification/status"), "organization-trust-map.verification", `A verification status must be one of ${VERIFICATION_STATUSES.join(", ")}.`, pos));
      }
    }
  }
  if (raw.unknown !== undefined) {
    if (!isRecord(raw.unknown)) {
      problems.push(problem(entryPath(repository, index, "unknown"), "organization-trust-map.unknown", "`unknown` must be `{ reason }` with a non-empty reason and an optional non-empty needed evidence id.", pos));
    } else {
      if (!nonEmpty(raw.unknown.reason)) {
        problems.push(problem(entryPath(repository, index, "unknown/reason"), "organization-trust-map.unknown", "An unknown needs a non-empty reason a reader can act on.", pos));
      }
      if (raw.unknown.neededEvidence !== undefined && !nonEmpty(raw.unknown.neededEvidence)) {
        problems.push(problem(entryPath(repository, index, "unknown/neededEvidence"), "organization-trust-map.unknown", "`neededEvidence` must be a non-empty evidence id when it is written.", pos));
      }
    }
  }
  return problems;
}

/** One scope limit with a known kind and a non-empty value. */
function validScope(value: unknown): value is KnowledgeScope {
  return isRecord(value) && typeof value.kind === "string" && (SCOPE_KINDS as readonly string[]).includes(value.kind) && nonEmpty(value.value);
}

/** Problems with the shared evidence list: shape and a repeated id. */
function evidenceProblems(entries: readonly unknown[]): readonly OrganizationTrustMapProblem[] {
  const problems: OrganizationTrustMapProblem[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!usableEvidence(entry)) {
      problems.push(problem(`/evidence/${index}`, "organization-trust-map.evidence", "An evidence entry needs a non-empty id, a source kind, a source origin, and a snapshot id."));
      continue;
    }
    if (ids.has(entry.id)) {
      problems.push(problem(`/evidence/${index}/id`, "organization-trust-map.evidence", `Evidence id "${entry.id}" is recorded more than once; record one entry per id.`, entry.pos));
    } else {
      ids.add(entry.id);
    }
  }
  return problems;
}

/** One evidence entry with the fields the vocabulary reads. */
function usableEvidence(value: unknown): value is EvidenceEntryInput {
  if (!isRecord(value) || !nonEmpty(value.id)) return false;
  if (!isRecord(value.source) || typeof value.source.kind !== "string" || !["test", "ci", "benchmark"].includes(value.source.kind)) return false;
  if (!nonEmpty(value.source.origin) || !nonEmpty(value.snapshot)) return false;
  return value.pos === undefined || validSourcePos(value.pos);
}

/**
 * Problems with the public selection. An id on an unpublished repository is refused instead of silently dropped, so the
 * caller learns that the policy and the selection disagree.
 */
function publicProblems(input: OrganizationTrustMapInput): readonly OrganizationTrustMapProblem[] {
  if (!Array.isArray(input.public) || !Array.isArray(input.repositories)) return [];
  const problems: OrganizationTrustMapProblem[] = [];
  const seen = new Set<string>();
  const published = new Set<string>();
  const restricted = new Set<string>();
  const declared = new Set<string>();
  for (const repository of input.repositories) {
    if (!isRecord(repository) || !nonEmpty(repository.namespace) || !Array.isArray(repository.entries)) continue;
    for (const entry of repository.entries) {
      if (!isRecord(entry) || !nonEmpty(entry.id)) continue;
      const id = qualified(repository.namespace, entry.id);
      declared.add(id);
      (repository.public === true ? published : restricted).add(id);
    }
  }
  for (let index = 0; index < input.public.length; index += 1) {
    const id = input.public[index];
    if (typeof id !== "string" || id.trim() === "") continue;
    if (seen.has(id)) {
      problems.push(problem(`/public/${index}`, "organization-trust-map.duplicate-public", `\`public\` names "${id}" more than once; publish one id once.`));
      continue;
    }
    seen.add(id);
    if (published.has(id)) continue;
    if (restricted.has(id)) {
      problems.push(problem(`/public/${index}`, "organization-trust-map.restricted-public", `"${id}" belongs to a repository that is not public; mark the repository public or remove the id.`));
    } else if (!declared.has(id)) {
      problems.push(problem(`/public/${index}`, "organization-trust-map.unknown-public", `\`public\` names "${id}", and no entry declares that qualified id.`));
    }
  }
  return problems;
}

/** Sorts problems by pointer, then code, then message. */
function ordered(problems: readonly OrganizationTrustMapProblem[]): readonly OrganizationTrustMapProblem[] {
  return [...problems].sort((a, b) => byCodePoint(a.path, b.path) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message));
}

/** One evidence record as the map shows it, with a source only when that origin is public. */
function citationOf(id: string, record: EvidenceRecord | undefined, entry: EvidenceEntryInput | undefined): TrustMapCitation {
  const origin = record?.source?.origin ?? entry?.source.origin;
  return {
    id,
    state: record?.status ?? "missing",
    resolved: record?.status === "verified",
    reason: record?.reason.message ?? `No evidence record exists for "${id}".`,
    ...(origin !== undefined && publicOrigin(origin) ? { source: origin } : {}),
  };
}

/** The state one entry's trust rests on. */
function trustOf(entry: TrustMapEntryInput, citations: readonly TrustMapCitation[]): { readonly status: TrustMapStatus; readonly reason: string } {
  if (entry.knowledge === "unknown" || entry.knowledge === "unsupported") {
    return {
      status: "unknown",
      reason: `The entry declares knowledge ${entry.knowledge}; evidence does not upgrade that declaration.`,
    };
  }
  const status = entry.verification?.status;
  if (status === "failed" || status === "timed-out" || status === "rejected") {
    return { status: "failed", reason: `The verification check is ${status}.` };
  }
  if (status === "unrun") {
    return { status: "unknown", reason: "The verification check has not run, so the entry stays unknown." };
  }
  if (citations.length === 0) {
    return status === "passed"
      ? { status: "unverified", reason: "The check passed, but no evidence record is cited." }
      : { status: "unknown", reason: "No evidence record is cited and no verification check is recorded." };
  }
  const unresolved = citations.filter((citation) => !citation.resolved).length;
  if (unresolved > 0) {
    return {
      status: "unverified",
      reason: `${unresolved} of ${citations.length} cited evidence records are not verified for this snapshot.`,
    };
  }
  return { status: "verified", reason: "Every cited evidence record is verified for this snapshot." };
}

/** One entry's declared unknown, resolved only by a verified needed record. */
function unknownOf(entry: TrustMapEntryInput, records: ReadonlyMap<string, EvidenceRecord>, sources: ReadonlyMap<string, EvidenceEntryInput>): TrustMapUnknownReport | undefined {
  const unknown = entry.unknown;
  if (unknown === undefined) return undefined;
  if (unknown.neededEvidence === undefined) {
    return { reason: unknown.reason, status: "open" };
  }
  const evidence = citationOf(unknown.neededEvidence, records.get(unknown.neededEvidence), sources.get(unknown.neededEvidence));
  return {
    reason: unknown.reason,
    neededEvidence: unknown.neededEvidence,
    status: evidence.resolved ? "resolved" : "open",
    evidence,
  };
}

/** The scope limits in their fixed order. */
function scopeOf(scope: readonly KnowledgeScope[]): readonly KnowledgeScope[] {
  return [...scope].sort((a, b) => byCodePoint(a.kind, b.kind) || byCodePoint(a.value, b.value));
}

/** The counts of one variant. */
function countsOf(repositories: readonly TrustMapRepository[], withheldRepositories: number, withheldEntries: number): TrustMapCounts {
  const entries = repositories.flatMap((repository) => repository.entries);
  const unknowns = entries.map((entry) => entry.unknown).filter((unknown) => unknown !== undefined);
  const counts: Record<TrustMapStatus, number> = { verified: 0, unverified: 0, failed: 0, unknown: 0 };
  for (const entry of entries) counts[entry.status] += 1;
  return {
    repositories: repositories.length,
    entries: entries.length,
    verified: counts.verified,
    unverified: counts.unverified,
    failed: counts.failed,
    unknown: counts.unknown,
    evidenceVerified: entries.flatMap((entry) => entry.evidence).filter((citation) => citation.resolved).length,
    evidenceTotal: entries.flatMap((entry) => entry.evidence).length,
    unknowns: unknowns.length,
    unknownsOpen: unknowns.filter((unknown) => unknown.status === "open").length,
    unknownsResolved: unknowns.filter((unknown) => unknown.status === "resolved").length,
    withheldRepositories,
    withheldEntries,
  };
}

/** Reads one repository's evidence against its own snapshot and maps every cited and needed id. */
function evidenceOf(input: OrganizationTrustMapInput, repository: TrustMapRepositoryInput): {
  readonly records: ReadonlyMap<string, EvidenceRecord>;
  readonly sources: ReadonlyMap<string, EvidenceEntryInput>;
} {
  const cited = repository.entries.flatMap((entry) => [
    ...entry.evidence,
    ...(entry.unknown?.neededEvidence === undefined ? [] : [entry.unknown.neededEvidence]),
  ]);
  const sources = new Map(input.evidence.map((entry) => [entry.id, entry]));
  const report = readEvidenceVocabulary({
    snapshot: repository.snapshot,
    asOf: input.asOf,
    maxAgeDays: input.maxAgeDays,
    required: [...new Set(cited)].sort(byCodePoint),
    entries: input.evidence,
  });
  return { records: new Map(report.records.map((record) => [record.id, record])), sources };
}

/** Builds one published repository in the map. */
function repositoryOut(
  repository: TrustMapRepositoryInput,
  entries: readonly TrustMapEntryInput[],
  evidence: ReturnType<typeof evidenceOf>,
): TrustMapRepository {
  const published = [...entries]
    .sort((a, b) => byCodePoint(qualified(repository.namespace, a.id), qualified(repository.namespace, b.id)))
    .map((entry) => {
      const citations = [...entry.evidence]
        .sort(byCodePoint)
        .map((id) => citationOf(id, evidence.records.get(id), evidence.sources.get(id)));
      const trust = trustOf(entry, citations);
      const unknown = entry.unknown === undefined ? undefined : unknownOf(entry, evidence.records, evidence.sources);
      return {
        id: qualified(repository.namespace, entry.id),
        namespace: repository.namespace,
        local: entry.id,
        title: entry.title,
        source: formatSpan(entry.source),
        knowledge: entry.knowledge,
        scope: scopeOf(entry.scope),
        status: trust.status,
        reason: trust.reason,
        evidence: citations,
        ...(entry.verification === undefined ? {} : { verification: entry.verification }),
        ...(unknown === undefined ? {} : { unknown }),
      } satisfies TrustMapEntry;
    });
  return {
    namespace: repository.namespace,
    title: repository.title,
    snapshot: repository.snapshot,
    entries: published,
  };
}

/** One variant of the map over the repositories it publishes. */
function variantOf(
  input: OrganizationTrustMapInput,
  variant: TrustMapVariant,
  publicIds: ReadonlySet<string>,
  withheldRepositories: number,
  withheldEntries: number,
): OrganizationTrustMap {
  const repositories = [...input.repositories]
    .sort((a, b) => byCodePoint(a.namespace, b.namespace))
    .filter((repository) => variant === "private" || repository.public === true)
    .map((repository) => {
      const entries = variant === "private"
        ? repository.entries
        : repository.entries.filter((entry) => publicIds.has(qualified(repository.namespace, entry.id)));
      return repositoryOut(repository, entries, evidenceOf(input, repository));
    });
  return {
    version: VERSION,
    format: "mizzen-organization-trust-map",
    variant,
    asOf: input.asOf,
    repositories,
    counts: countsOf(repositories, withheldRepositories, withheldEntries),
  };
}

/**
 * Builds the private and public variants from one input. Every value is validated before either map is built, so an
 * input with any problem returns no map at all.
 */
export function createOrganizationTrustMap(value: OrganizationTrustMapInput | unknown): OrganizationTrustMapResult {
  const raw = isRecord(value) ? value : {};
  const problems = [
    ...topProblems(value),
    ...repositoryProblems(Array.isArray(raw.repositories) ? raw.repositories : []),
    ...publicProblems(raw as unknown as OrganizationTrustMapInput),
    ...evidenceProblems(Array.isArray(raw.evidence) ? raw.evidence : []),
  ];
  if (problems.length > 0) return { problems: ordered(problems) };
  const input = value as OrganizationTrustMapInput;
  const publicIds = new Set(input.public);
  const totalEntries = input.repositories.reduce((total, repository) => total + repository.entries.length, 0);
  const withheldRepositories = input.repositories.filter((repository) => repository.public !== true).length;
  const withheldEntries = totalEntries - input.repositories
    .filter((repository) => repository.public === true)
    .reduce((total, repository) => total + repository.entries.filter((entry) => publicIds.has(qualified(repository.namespace, entry.id))).length, 0);
  return {
    map: variantOf(input, "private", publicIds, 0, 0),
    publicMap: variantOf(input, "public", publicIds, withheldRepositories, withheldEntries),
    problems: [],
  };
}

/** One variant as canonical JSON with one trailing LF; two producers give the same bytes. */
export function organizationTrustMapJson(map: OrganizationTrustMap): string {
  return `${canonicalJson(map)}\n`;
}

/** Escapes text for HTML text and attribute values. */
function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

/** One evidence list as deterministic HTML. */
function evidenceHtml(evidence: readonly TrustMapCitation[]): string[] {
  if (evidence.length === 0) return ['<p class="evidence empty">No evidence is cited.</p>'];
  const lines = ['<ul class="evidence">'];
  for (const citation of evidence) {
    const source = citation.source === undefined ? "" : ` <a href="${escapeHtml(citation.source)}">source</a>`;
    lines.push(`<li class="evidence ${citation.state}"><code>${escapeHtml(citation.id)}</code>: ${citation.state}. ${escapeHtml(citation.reason)}${source}</li>`);
  }
  lines.push("</ul>");
  return lines;
}

/** One entry as deterministic HTML. */
function entryHtml(entry: TrustMapEntry): string[] {
  const lines = [
    `<article class="entry ${entry.status}" id="entry-${escapeHtml(entry.id)}">`,
    `<h3><code>${escapeHtml(entry.id)}</code> ${escapeHtml(entry.title)}</h3>`,
    `<p class="status">${entry.status}. ${escapeHtml(entry.reason)}</p>`,
    `<p class="source"><code>${escapeHtml(entry.source)}</code></p>`,
    `<p class="knowledge">Knowledge: ${entry.knowledge}. Scope: ${entry.scope.length === 0 ? "everywhere" : entry.scope.map((item) => `${escapeHtml(item.kind)}=${escapeHtml(item.value)}`).join(", ")}.</p>`,
    ...evidenceHtml(entry.evidence),
  ];
  if (entry.verification !== undefined) {
    lines.push(`<p class="verification">Check <code>${escapeHtml(entry.verification.check)}</code>: ${entry.verification.status}.</p>`);
  }
  if (entry.unknown !== undefined) {
    const needed = entry.unknown.neededEvidence === undefined ? "" : ` Needs <code>${escapeHtml(entry.unknown.neededEvidence)}</code>.`;
    const citation = entry.unknown.evidence === undefined ? "" : ` ${entry.unknown.evidence.state}. ${escapeHtml(entry.unknown.evidence.reason)}`;
    lines.push(`<p class="unknown">Unknown (${entry.unknown.status}): ${escapeHtml(entry.unknown.reason)}${needed}${citation}</p>`);
  }
  lines.push("</article>");
  return lines;
}

/** One variant as one deterministic HTML page. */
export function organizationTrustMapHtml(map: OrganizationTrustMap): string {
  const counts = map.counts;
  const lines: string[] = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    "<title>Organization trust map</title>",
    "</head>",
    "<body>",
    "<main>",
    "<h1>Organization trust map</h1>",
    `<p class="variant">Variant: ${map.variant}. Evidence read on <time datetime="${map.asOf}">${map.asOf}</time>.</p>`,
    `<p class="counts">${counts.repositories} repositor${counts.repositories === 1 ? "y" : "ies"}, ${counts.entries} entr${counts.entries === 1 ? "y" : "ies"}: ${counts.verified} verified, ${counts.unverified} unverified, ${counts.failed} failed, ${counts.unknown} unknown.</p>`,
    `<p class="unknowns">${counts.unknowns} unknown${counts.unknowns === 1 ? "" : "s"}: ${counts.unknownsOpen} open, ${counts.unknownsResolved} resolved.</p>`,
    "<h2>Repositories</h2>",
  ];
  if (map.repositories.length === 0) lines.push('<p class="empty">No repository is published in this variant.</p>');
  for (const repository of map.repositories) {
    lines.push(`<section class="repository" id="repository-${escapeHtml(repository.namespace)}">`);
    lines.push(`<h2><code>${escapeHtml(repository.namespace)}</code> ${escapeHtml(repository.title)}</h2>`);
    lines.push(`<p class="snapshot">Snapshot <code>${escapeHtml(repository.snapshot)}</code></p>`);
    for (const entry of repository.entries) lines.push(...entryHtml(entry));
    lines.push("</section>");
  }
  lines.push(`<p class="withheld">${counts.withheldRepositories} repositor${counts.withheldRepositories === 1 ? "y" : "ies"} and ${counts.withheldEntries} entr${counts.withheldEntries === 1 ? "y" : "ies"} withheld from public output.</p>`);
  lines.push("</main>");
  lines.push("</body>");
  lines.push("</html>");
  return `${lines.join("\n")}\n`;
}
