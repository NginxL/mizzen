# Organization trust map

Status: version 1, specified for 0.3.0 (`030-organization-trust-map`, #1558, #1660, #1663, #1668). This note fixes the
public contract; the builder compiles into the package as `dist/federation/trust-map.js`, and the types ship from
`@velella/mizzen/contracts` with `ORGANIZATION_TRUST_MAP_VERSION`.

An organization's confidence is spread over several repositories, and a reader cannot judge it from one repository at a
time. The trust map combines two namespaced repository bundles into one document: every entry's declared knowledge, the
evidence it cites, the verification check that ran, and the unknown it still carries. The same input produces two
variants: the private map for the organization, and the filtered public map that names only what may be shared.

Building is deterministic and offline: the same input gives the same JSON and HTML bytes, with no clock, network read,
environment value, or absolute path deciding anything. Repository and entry arrays are sorted by namespace and
qualified id, so the caller's order never reaches the output.

## Version boundary

- `ORGANIZATION_TRUST_MAP_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 owns the field names below. A top-level field version 1 does not name is refused with
  `organization-trust-map.unknown-key` instead of being guessed or dropped.
- The evidence it reads is `EVIDENCE_VOCABULARY_VERSION` 1, and a verification status is the existing
  `VerificationCheckStatus`.
- An additive field keeps version 1. A change to what `verified` means, to how a public variant is filtered, or to an
  existing field bumps the version.

The contract types live in `src/contracts/organization-trust-map.ts` and are type-only. The package entry stays `version`
only and the public subpaths stay `.`, `./contracts`, `./reports`, and `./package.json`. A consumer imports the compiled
module from the installed package, as the acceptance test does:

```ts
import { createOrganizationTrustMap, organizationTrustMapJson, organizationTrustMapHtml } from "./node_modules/@velella/mizzen/dist/federation/trust-map.js";
```

## Input shape

`createOrganizationTrustMap(input)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `asOf` | yes | A fixed `YYYY-MM-DD` day; the clock is never read. |
| `maxAgeDays` | yes | Whole days an evidence entry stays fresh; zero or more. |
| `public` | yes | The qualified entry ids (`namespace/id`) the public variant may name. Every other entry is withheld. |
| `repositories` | yes | Exactly two repository bundles; a duplicate namespace is refused. |
| `evidence` | yes | `EvidenceEntryInput[]`, exactly as the versioned evidence vocabulary reads them. |

One repository is:

| Field | Required | Meaning |
| --- | --- | --- |
| `namespace` | yes | The identity prefix: non-empty, no `/`, unique across the two repositories. |
| `title` | yes | The repository title, published only when `public` is `true`. |
| `snapshot` | yes | The snapshot id its evidence is read against, non-empty. |
| `public` | no | `true` publishes the repository and lets `public` name its entries; absent or `false` restricts it. |
| `entries` | yes | The repository's entries, in any order. |

One entry is:

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | Stable local id, unique inside its repository. The public identity is `<namespace>/<id>`. |
| `title` | yes | The human title, rendered only where the entry is published. |
| `source` | yes | A `SourcePos` in a repository-relative file with forward slashes and inclusive lines. |
| `knowledge` | yes | One of `unknown`, `unsupported`, `unverified`, `not-applicable`, `out-of-scope`. |
| `scope` | yes | `KnowledgeScope[]`; empty means the entry applies everywhere. |
| `evidence` | yes | Evidence ids the entry cites; a missing id becomes a `missing` citation. |
| `verification` | no | `{ check, status }`, where `status` is a `VerificationCheckStatus`. |
| `unknown` | no | `{ reason, neededEvidence? }`, stated in the author's own words. |

Both repositories share one evidence list. Each repository's citations are read against its own `snapshot`, so evidence
produced for one repository never verifies the other. Two repositories may use the same local id; the qualified
identity keeps them distinct. One namespace cannot be used twice: that would silently merge two repositories and is
refused.

## Trust status

An entry's status is derived, never declared:

| Status | When |
| --- | --- |
| `unknown` | No evidence is cited and no check is recorded; a recorded check has not run; or `knowledge` is `unknown` or `unsupported`. |
| `failed` | A recorded check is `failed`, `timed-out`, or `rejected`. |
| `unverified` | Evidence is cited but at least one record is not `verified` for this snapshot, or a passed check cites no evidence at all. |
| `verified` | At least one evidence record is cited, every cited record is `verified`, and every recorded check passed. |

No other state upgrades an entry. A missing, stale, unknown, or invalid record leaves it `unverified`; an absent record,
an unrun check, or a declared unknown leaves it `unknown`. The reason is one fixed sentence per case, so a reader
always sees why.

The declared unknown has its own state: `resolved` exactly when `neededEvidence` names a `verified` record read for
this repository's snapshot, and `open` otherwise. An open unknown keeps its reason and needed id visible; it never
changes the trust status by itself.

## Output shape

The builder returns two variants, both only when every input value passed:

- `map` — the private variant: every repository and every entry.
- `publicMap` — the public variant: only repositories marked `public` and entries named in `public`.
- `problems` — a sorted list of `{ path, code, message, pos? }`.

A map carries `version`, `format` (`"mizzen-organization-trust-map"`), `variant` (`"private"` or `"public"`), `asOf`,
`repositories`, and `counts`.

Each repository has `namespace`, `title`, `snapshot`, and `entries` sorted by qualified id. Each entry has:

- `id` (qualified), `namespace`, `local`, `title`, `source` (`file:line:column-endLine:endColumn`);
- `knowledge`, `scope` sorted by kind then value;
- `status` and its `reason`;
- `evidence`, the citations sorted by id, each with `state`, `resolved`, the vocabulary's reason, and a source only
  when it is a credential-free `https:` URL;
- `verification` and `unknown` when the entry declares them.

`counts` has `repositories`, `entries`, `verified`, `unverified`, `failed`, `unknown`, `evidenceVerified`,
`evidenceTotal`, `unknowns`, `unknownsOpen`, `unknownsResolved`, `withheldRepositories`, and `withheldEntries`. In the
public variant, the first ten count only published rows; the two withheld counts state what was left out. In the
private variant both are `0`.

## Public filtering

The public variant filters before rendering a title or metadata. A repository whose `public` is not `true` is dropped
whole; none of its namespace, title, snapshot, entries, evidence, or unknowns is published. Inside a published
repository, an entry is kept only when its qualified id is listed in `public`; every other entry is dropped whole.

A dropped row contributes only to `withheldRepositories` or `withheldEntries`. Its title, source span, scope, knowledge,
verification check, evidence ids, and unknown reason never reach the public JSON or HTML. The private variant retains
them for the organization.

`public` must name a declared qualified id on a repository marked `public`. A repeated id and an id that names a
restricted repository are refused, so a caller cannot silently ask for metadata the policy forbids.

## Canonical representation and rendering

`organizationTrustMapJson(map)` writes canonical JSON: object keys sorted at every level, no insignificant whitespace,
and exactly one trailing LF.

`organizationTrustMapHtml(map)` writes one deterministic page. It prints the variant, the day, the counts, then each
repository and entry with its status, reason, knowledge, evidence, verification, and unknown. A public page prints only
the published rows and the withheld totals. Text and attributes are escaped; the page carries no script, no stylesheet,
no external resource, and no value outside the map.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, one sentence that says what to write instead, and
the exact input `source` when one is valid. They are sorted by path, then code, then message.

| Code | When |
| --- | --- |
| `organization-trust-map.version` | `version` is not 1, or the input is not an object. |
| `organization-trust-map.unknown-key` | A top-level field version 1 does not name. |
| `organization-trust-map.as-of` | `asOf` is not a single `YYYY-MM-DD` day. |
| `organization-trust-map.max-age` | `maxAgeDays` is not a non-negative whole number. |
| `organization-trust-map.repositories` | `repositories` is not exactly two repositories. |
| `organization-trust-map.namespace` | A namespace is empty or contains `/` or whitespace. |
| `organization-trust-map.duplicate-namespace` | Two repositories claim one namespace. |
| `organization-trust-map.repository` | A repository lacks a title or a non-empty snapshot, or `public` is not a boolean. |
| `organization-trust-map.entry` | An entry lacks a non-empty local id or title, or `entries` is not an array. |
| `organization-trust-map.duplicate-entry` | Two entries in one repository share a local id. |
| `organization-trust-map.source` | An entry source is not a repository-relative inclusive `SourcePos`. |
| `organization-trust-map.knowledge` | `knowledge` is not one of the five declared statuses. |
| `organization-trust-map.scope` | A scope limit is not `{ kind, value }` with a known kind and non-empty value. |
| `organization-trust-map.evidence` | A citation list or an evidence entry is malformed, or one evidence id is recorded twice. |
| `organization-trust-map.verification` | A verification is not `{ check, status }` with a known status. |
| `organization-trust-map.unknown` | An unknown lacks a non-empty reason, or `neededEvidence` is not a non-empty string. |
| `organization-trust-map.public` | `public` is not a list of non-empty strings. |
| `organization-trust-map.duplicate-public` | `public` names one id twice. |
| `organization-trust-map.unknown-public` | `public` names a qualified id the input does not declare. |
| `organization-trust-map.restricted-public` | `public` names an entry whose repository is not public. |

Every problem is reported before either variant is built, because a map over a guessed shape would not be the one a
consumer reads.

## Fixture and expected results

`test/fixtures/verified-change/organization-trust-map/` holds the representative cases:

- `input.json` — `atlas` is public and `beacon` is restricted. Both declare a local `pricing` entry, so the qualified
  ids stay distinct. `atlas/docs-home` is verified by a fresh test, `atlas/api-errors` is unverified because its
  benchmark is stale while its declared unknown is resolved by a fresh test, `atlas/pricing` failed its check, and
  `atlas/billing` declares unknown knowledge despite verified evidence. `beacon/pricing` is verified and
  `beacon/security` records no evidence at all. Three of the six entries are named in `public`.
- `map.json` — the canonical private JSON.
- `public-map.json` — the canonical public JSON; no restricted title, namespace, source, unknown, or evidence id
  appears.
- `map.html` — the private HTML page.
- `expected.json` — the pinned counts, per-entry statuses, resolved and open unknowns, and the strings the public
  variant must not contain.
- `invalid-input.json` — a duplicate namespace-free set of shape faults: a repeated public id, a public id on a
  restricted repository, an unknown public id, an invalid knowledge status, an absolute source, a repeated entry id, an
  unknown verification status, an empty snapshot, and a repeated evidence id; the positioned diagnostics.

`test/organization-trust-map-spec.test.ts` checks the fixtures against the contract without calling the
implementation. `test/organization-trust-map.test.ts` covers the builder, the verified-only-with-evidence rule, the
unknown-never-upgraded rule, public filtering, namespace collisions, deterministic ordering, and every diagnostic.
`test/verified-change/organization-trust-map.test.ts` is case `acc-030-organization-trust-map`: it compiles the package
into a temporary folder, copies the fixtures to a clean project, imports the compiled module, and compares the
checked-in JSON and HTML bytes and the positioned diagnostics. An absent or unexecuted case fails the release gate.

Registering this scenario in `release/scope.json` happens with the release epic, which owns the ledger; this note and
the installed acceptance case are the ledger evidence until then.
