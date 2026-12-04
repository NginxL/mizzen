# Source-guided Documentation Tour

Status: version 1, specified for 0.3.0 (`030-source-guided-tour`, #1551, #1643, #1646, #1651). This note fixes the
public contract; the builder compiles into the package as `dist/graph/tour.js`, and its types and
`SOURCE_TOUR_VERSION` ship from `@velella/mizzen/contracts`.

A documentation page is easier to trust when a reader can leave the sentence and land on the exact source span it
describes, whether that source is code, data, a test, a decision, or another document. The tour is that public
artifact: one canonical JSON document and one HTML page of stops. Every stop names the public page it belongs to, the
source span a reader follows, and the snapshot that span was read at. A stop recorded at another snapshot is `stale`,
so a changed tree surfaces the reference that no longer matches instead of a location that is quietly wrong.

The tour is deterministic and offline. The same input gives the same JSON and HTML bytes, with no clock, network read,
environment value, or local absolute path deciding anything.

## Version boundary

- `SOURCE_TOUR_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 owns the field names below. A top-level field version 1 does not name is refused with
  `source-tour.unknown-key` instead of being guessed or dropped.
- A stop's source snapshot is compared for equality with the input snapshot. Version 1 has no range or ancestry rule;
  a future rule is a new version.
- An additive field keeps version 1. A change to what `current` means, or to an existing field, bumps the version.

## Input shape

`createSourceTour(input)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `snapshot` | yes | The current snapshot id every stop is compared against, non-empty. |
| `public` | yes | The stop ids a public artifact may name. Every other stop is withheld. |
| `stops` | yes | `[{ id, title, page, source }]`; one stop per id. An id uses letters, digits, dot, dash, or underscore and starts with a letter or digit, so it is a stable fragment. |

`source` is `{ kind, span, snapshot, symbol?, record?, decision? }`:

- `kind` is `code`, `data`, `test`, `decision`, or `doc`.
- `span` is a `SourcePos` with 1-based inclusive lines and columns. Its `file` is repository-relative with forward
  slashes, no empty, `.`, or `..` segment. `endLine` is never before `line`, and on one line `endColumn` is never
  before `column`.
- `snapshot` is the snapshot id the span was read at, non-empty.
- `symbol`, `record`, and `decision` are optional non-empty names for the target.

`page` is the public page the stop belongs to: a repository-relative path or a credential-free `https:` URL. A page
that is absolute, uses backslashes, or carries a user or password is refused with `source-tour.page`.

## Output shape

The builder returns exactly one of:

- a `SourceTourReport` with every list sorted;
- a list of `{ path, code, message, pos? }` problems, and no report.

The report carries `version`, `format` (`"mizzen-source-guided-tour"`), `snapshot`, `stops`, `current`, `stale`, and
`withheld`.

- `stops` is the public stops sorted by id. Each entry has `id`, `title`, `page`, `source`, `status`, `anchor`, `link`,
  `sourceLink`, and `reason`.
- `status` is `current` exactly when `source.snapshot` equals `snapshot`; every other stop is `stale`.
- `anchor` is `stop-<id>`, the fragment that stays the same across snapshots. `link` is `<page>#stop-<id>`.
  `sourceLink` is `<span.file>#L<span.line>`; the readable span is the `source.span`.
- `current` and `stale` count public stops by status. `withheld` counts stops left out because their ids are not in
  `public`.
- `reason` states why the stop is current or names the snapshot it was recorded at.

The source span is copied unchanged from the input. A stale stop keeps its recorded span and snapshot: it is shown as
stale, never re-pointed at a guessed location.

## Public filtering

Only stop ids named in `public` are rendered. The report counts the rest, and the HTML prints that count. A withheld
stop's title, page, span, and optional names never appear in the JSON or HTML. Stops that are not public also do not
contribute to `current` or `stale`.

## Canonical representation and rendering

`sourceTourJson(report)` writes canonical JSON: object keys sorted at every level, no insignificant whitespace, and
exactly one trailing LF.

`sourceTourHtml(report)` writes one deterministic page. It prints the snapshot and counts, then one ordered stop per
public stop with its title as a stable link to `<page>#stop-<id>`, its kind, its status and reason, and a link to
`path#line` with the readable span. Text and attributes are escaped. The page carries no script, no stylesheet, no
external resource, and no value outside the public report.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, one sentence that says what to write instead, and
the exact input `span` when one is valid.

| Code | When |
| --- | --- |
| `source-tour.version` | `version` is not 1, or the input is not an object. |
| `source-tour.unknown-key` | A top-level field version 1 does not name. |
| `source-tour.type` | `snapshot`, `public`, or `stops` has the wrong shape. |
| `source-tour.snapshot` | `snapshot` is empty. |
| `source-tour.stop` | A stop is not an object, or its id is not a stable id, or its title is empty. |
| `source-tour.page` | A stop page is not a public page reference. |
| `source-tour.source` | `source` is not an object, its snapshot is empty, or an optional name is empty. |
| `source-tour.kind` | `source.kind` is not one of the five kinds. |
| `source-tour.span` | A source span is not a repository-relative position. |
| `source-tour.duplicate-stop` | Two stops share one id. |
| `source-tour.duplicate-public` | `public` names one id twice. |
| `source-tour.unknown-public` | `public` names an id no stop has. |

Every problem is reported before a report is built, because a report over a guessed shape would not be the one a
consumer reads.

## Determinism

Stops are sorted by id and problems by path then code. Equal input gives equal bytes whatever order the stop arrays
were written in. No timestamp, host name, or absolute folder is written.

## Fixture and expected results

`test/fixtures/verified-change/source-guided-tour/` holds the representative cases:

- `input.json` — public stops for code, data, a test, a decision, and a document, plus one private stop. The test stop is
  bound to an earlier snapshot, so it is `stale`; the rest are `current`. The report is four current, one stale, one
  withheld.
- `moved-input.json` — a later snapshot where the code stop follows its moved source path and stays current, while the
  test stop still names the earlier snapshot and stays stale.
- `duplicate-stop-input.json` — two stops share an id; the second span positions `source-tour.duplicate-stop`.
- `unknown-public-input.json` — `public` names a stop that does not exist; `source-tour.unknown-public`.
- `expected.json` — the pinned per-stop statuses and kinds, counts, diagnostic codes, and positions.
- `report.json` and `report.html` — the canonical bytes for `input.json`.

`test/source-guided-tour-spec.test.ts` checks the fixture against the contract. `test/source-guided-tour.test.ts` covers
the builder, the snapshot rule, deterministic ordering, public filtering, and every diagnostic.
`test/verified-change/source-guided-tour.test.ts` is case `acc-030-source-guided-tour`: it compiles the package into a
temporary folder, copies the fixture to a clean project, imports `graph/tour.js`, and compares the JSON and HTML bytes,
follows every stop to its span, checks the moved-snapshot stale status, and reads the observed diagnostic. An absent or
unexecuted case fails the release gate.

## Conformance

A producer conforms when the tour it builds from the fixture is byte-identical to the checked-in JSON and HTML, and when
the duplicate-stop fixture gives the same positioned diagnostic. A consumer conforms when it reads the JSON, follows
each public stop's `link` and `sourceLink`, and agrees on the current and stale counts without importing the engine.
Conformance is claimed only for the fields the fixtures exercise.

Registering this scenario in `release/scope.json` happens with the release epic, which owns the ledger; this note and
the installed acceptance case are the ledger evidence until then.
