/**
 * The versioned Multi-repository Trust Map (#1660, #1663, #1668): one shareable JSON document and HTML page that
 * combines two namespaced repository bundles into a single map of knowledge, evidence, verification, and unknowns.
 *
 * Every identity is fully qualified — `namespace/id` — so two repositories may name the same local page or record
 * without colliding. Two repositories that claim the same namespace are refused instead of silently merged.
 *
 * The builder produces two variants from one input. The private variant shows every repository and entry; the public
 * variant drops every repository not marked `public` and every entry whose qualified id is not listed, before a title,
 * a source span, a scope, an unknown reason, or a verification check is rendered. A withheld row never appears; the
 * counts keep its existence visible without printing the metadata.
 *
 * Evidence is read by the versioned evidence vocabulary against each repository's snapshot. An entry is `verified`
 * only when every cited evidence record is verified for that snapshot and every recorded check passed. A missing,
 * stale, unknown, or invalid record leaves the entry `unverified`; no record and no check leaves it `unknown`; a
 * failed, timed-out, or rejected check leaves it `failed`. A declaration of `unknown` or `unsupported` knowledge is
 * never upgraded by evidence.
 *
 * `createOrganizationTrustMap`, `organizationTrustMapJson`, and `organizationTrustMapHtml` live in
 * `../federation/trust-map.ts`; the contract types here are type-only and add no runtime export.
 */
import type { EvidenceEntryInput, EvidenceState } from "./evidence.ts";
import type { KnowledgeScope, KnowledgeStatus } from "./knowledge.ts";
import type { SourcePos } from "./source.ts";
import type { VerificationCheckStatus } from "./verification.ts";

/** The Trust Map format this release writes. Only 1 exists. */
export type OrganizationTrustMapVersion = 1;

/** Which of the two variants a map is: the organization's full view, or the filtered public view. */
export type TrustMapVariant = "private" | "public";

/** What a reader may conclude about one entry. Only `verified` is a trust claim. */
export type TrustMapStatus = "verified" | "unverified" | "failed" | "unknown";

/** Whether an entry's stated unknown is still open, or its needed evidence settled it. */
export type TrustMapUnknownStatus = "open" | "resolved";

/** One recorded verification check: the stable check id and how it ended. */
export interface TrustMapVerification {
  /** Stable check id, non-empty, such as `check-site`. */
  readonly check: string;
  /** How the check ended; only `passed` may support a verified entry. */
  readonly status: VerificationCheckStatus;
}

/** One unknown the entry declares, and the evidence id that would settle it. */
export interface TrustMapUnknown {
  /** Why the entry is unknown, in one sentence a reader can act on. */
  readonly reason: string;
  /** The evidence id whose verified record settles it; absent keeps the unknown open. */
  readonly neededEvidence?: string;
}

/** One entry as a repository writes it, before the two bundles are combined. */
export interface TrustMapEntryInput {
  /** Stable local id, unique in its repository; the public identity is `<namespace>/<id>`. */
  readonly id: string;
  /** The human title, rendered only in a variant that publishes the entry. */
  readonly title: string;
  /** The exact place the entry is written, relative to the repository root. */
  readonly source: SourcePos;
  /** The entry's declared knowledge status; `unknown` and `unsupported` are never upgraded by evidence. */
  readonly knowledge: KnowledgeStatus;
  /** The dimensions the entry is limited to; empty means it applies everywhere. */
  readonly scope: readonly KnowledgeScope[];
  /** Evidence ids the entry cites; a missing id stays a `missing` citation. */
  readonly evidence: readonly string[];
  /** The recorded check, when one exists. */
  readonly verification?: TrustMapVerification;
  /** The unknown the entry declares, when one exists. */
  readonly unknown?: TrustMapUnknown;
}

/** One namespaced repository bundle of the organization. */
export interface TrustMapRepositoryInput {
  /** The fully qualified identity prefix; unique across the two repositories and free of `/`. */
  readonly namespace: string;
  /** The repository's human title, rendered only when the repository is public. */
  readonly title: string;
  /** The snapshot id its evidence is read against, non-empty. */
  readonly snapshot: string;
  /** `true` publishes the repository title and lets its entries be listed in `public`. */
  readonly public?: boolean;
  /** Every entry, in any order; output sorts by qualified id. */
  readonly entries: readonly TrustMapEntryInput[];
}

/**
 * Everything a caller hands to the builder: the fixed evidence day, the qualified entry ids a public artifact may
 * name, exactly two namespaced repositories, and the evidence entries they cite.
 */
export interface OrganizationTrustMapInput {
  /** `ORGANIZATION_TRUST_MAP_VERSION`; this release reads only 1. */
  readonly version: 1;
  /** The fixed `YYYY-MM-DD` day evidence is read on; the clock is never read. */
  readonly asOf: string;
  /** Whole days an evidence entry stays fresh; zero or more. */
  readonly maxAgeDays: number;
  /** The qualified entry ids (`namespace/id`) the public variant may name; every other entry is withheld. */
  readonly public: readonly string[];
  /** Exactly two repository bundles; a duplicate namespace is refused. */
  readonly repositories: readonly TrustMapRepositoryInput[];
  /** Every evidence entry an entry may cite or need. */
  readonly evidence: readonly EvidenceEntryInput[];
}

/** One evidence record as the map shows it. */
export interface TrustMapCitation {
  /** The cited or needed evidence id. */
  readonly id: string;
  /** The versioned evidence state: `verified`, `stale`, `missing`, `unknown`, or `invalid`. */
  readonly state: EvidenceState;
  /** True only for a `verified` record; the one state that supports a trust claim. */
  readonly resolved: boolean;
  /** The vocabulary's sentence explaining the state. */
  readonly reason: string;
  /** The credential-free `https:` origin the evidence names; absent when it is not public. */
  readonly source?: string;
}

/** One entry's declared unknown as the map shows it. */
export interface TrustMapUnknownReport {
  readonly reason: string;
  /** The evidence id that would settle it, when the entry names one. */
  readonly neededEvidence?: string;
  /** `resolved` exactly when the needed evidence record is `verified`. */
  readonly status: TrustMapUnknownStatus;
  /** The needed evidence as read for this repository's snapshot; absent when no id is named. */
  readonly evidence?: TrustMapCitation;
}

/** One combined entry of the map. */
export interface TrustMapEntry {
  /** The fully qualified identity, `<namespace>/<id>`, unique in one map. */
  readonly id: string;
  readonly namespace: string;
  /** The local id the repository wrote. */
  readonly local: string;
  /** The human title; present only in a variant that publishes the entry. */
  readonly title: string;
  /** The source span as `file:line:column-endLine:endColumn`. */
  readonly source: string;
  readonly knowledge: KnowledgeStatus;
  /** The scope limits, sorted by kind then value. */
  readonly scope: readonly KnowledgeScope[];
  /** The trust state; `verified` only with every citation verified and every recorded check passed. */
  readonly status: TrustMapStatus;
  /** One sentence stating exactly why the entry has this status. */
  readonly reason: string;
  /** Cited evidence, sorted by id. */
  readonly evidence: readonly TrustMapCitation[];
  readonly verification?: TrustMapVerification;
  readonly unknown?: TrustMapUnknownReport;
}

/** One repository as the map shows it. */
export interface TrustMapRepository {
  readonly namespace: string;
  /** The repository title; present only in a variant that publishes the repository. */
  readonly title: string;
  readonly snapshot: string;
  /** Its published entries, sorted by qualified id. */
  readonly entries: readonly TrustMapEntry[];
}

/** The counts a map publishes; a public variant counts only what it publishes and keeps the withheld totals. */
export interface TrustMapCounts {
  readonly repositories: number;
  readonly entries: number;
  readonly verified: number;
  readonly unverified: number;
  readonly failed: number;
  readonly unknown: number;
  /** Cited evidence records that are `verified`. */
  readonly evidenceVerified: number;
  /** Every cited evidence record in the published entries. */
  readonly evidenceTotal: number;
  /** Declared unknowns in the published entries. */
  readonly unknowns: number;
  readonly unknownsOpen: number;
  readonly unknownsResolved: number;
  /** Repositories the public variant left out whole. */
  readonly withheldRepositories: number;
  /** Entries the public variant left out, by a private repository or an unpublished id. */
  readonly withheldEntries: number;
}

/** The combined map in one variant. */
export interface OrganizationTrustMap {
  /** `ORGANIZATION_TRUST_MAP_VERSION`; this release writes only 1. */
  readonly version: 1;
  readonly format: "mizzen-organization-trust-map";
  readonly variant: TrustMapVariant;
  /** The fixed day evidence was read on. */
  readonly asOf: string;
  /** Published repositories, sorted by namespace. */
  readonly repositories: readonly TrustMapRepository[];
  readonly counts: TrustMapCounts;
}

/** One reason the builder refused an input, positioned when the input gives a place. */
export interface OrganizationTrustMapProblem {
  /** JSON Pointer to the offending value, such as `/repositories/1/namespace`; `""` is the whole input. */
  readonly path: string;
  /** Stable identifier, such as `organization-trust-map.duplicate-namespace`. */
  readonly code: string;
  /** What is wrong and what to write instead, in one sentence. */
  readonly message: string;
  /** The exact input span the problem concerns, when one is valid. */
  readonly pos?: SourcePos;
}

/** The result of building: both variants only when every input value passed. */
export interface OrganizationTrustMapResult {
  /** The full variant; absent when a problem refused the input. */
  readonly map?: OrganizationTrustMap;
  /** The filtered public variant; absent when a problem refused the input. */
  readonly publicMap?: OrganizationTrustMap;
  readonly problems: readonly OrganizationTrustMapProblem[];
}
