# Shareable Migration Proof Card

Status: version 1, specified for 0.3.0 (`030-migration-proof-card`, #1650, #1655, #1657). This note fixes the
public contract; the card builder compiles into the package as `dist/import/proof-card.js`, and its types and
`MIGRATION_PROOF_CARD_VERSION` ship from `@velella/mizzen/contracts`.

A migration is only shareable when a reader can see how much of the source actually arrived and what still needs a
person, without running the importer. The card is that public artifact: one canonical JSON document built from the
accuracy and coverage reports the import command already computes. It reuses those reports instead of adding a
second migration vocabulary, so a card can never disagree with the preview a person sees.

Building is local and deterministic. No clock, network, environment, or file read decides a value, and the same
reports in any order give the same JSON bytes.

## Version boundary

- `MIGRATION_PROOF_CARD_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 reads the `AccuracyReport` of `src/import/accuracy.ts` and the `CoverageReport` of
  `src/import/coverage.ts` as the import command writes them into `.mizzen-import.json`. A change to what either
  report means is a new card version; the builder never guesses a field it does not know.
- An added card field is an additive change. Removing a field, or changing what `complete`, a count, or a coverage
  measure means, bumps the card version.

## Input shape

`migrationProofCardOf(input)` takes:

| Field | Required | Meaning |
| --- | --- | --- |
| `accuracy` | yes | The importer's accuracy report: every mapped file, its blocks, and how faithfully each arrived. |
| `coverage` | yes | The importer's coverage report: what each file carried before and after, per measure. |
| `public` | yes | The input paths a public card may name. Every other manual item is withheld. |

The builder does not parse untrusted JSON itself. A producer runs the importer, `buildMappings`, `rewriteLinks`,
`accuracyReport`, and `coverageReport` first, so a malformed source keeps its own positioned diagnostic.

## Output shape

`migrationProofCardOf` returns a `MigrationProofCardResult`: either a card, or the positioned diagnostics that
refused it.

| Field | Meaning |
| --- | --- |
| `version` | `1`. |
| `format` | `"mizzen-migration-proof-card"`. |
| `complete` | True exactly when no file and no block needs a person. |
| `files` | `{ full, approximate, manual }`, recounted from the accuracy report's files. |
| `blocks` | `{ full, approximate, manual }`, recounted from every block. |
| `coverage.before` | `{ blocks, links, assets, unsupported }`, summed from the coverage report's files. |
| `coverage.after` | The same four measures after the conversion. |
| `unresolved` | Every public manual block as `{ source, line, note }`, sorted by source and line. |
| `withheld` | How many manual items were omitted because their source is not in `public`. |

`migrationProofCardJson(card)` writes canonical JSON: object keys sorted at every level and one trailing LF.

Counts are recomputed from the reports' files rather than copied from their `counts` and `totals`, so a card stays
self-consistent and its bytes do not depend on the order the reports list their files.

`complete` is derived, never authored: a manual file or a manual block makes it false. The card publishes no
percentage, because a percentage rounds a single manual item away; exact counts and the unresolved list carry the
same information without hiding one item behind `99%`.

## Public filtering

A card is a public artifact. It publishes no destination, file content, raw output, or check command, and no
machine-local absolute path. A manual item whose source is not listed in `public` is omitted and counted in
`withheld`; it still keeps `complete` false, because the manual count comes from the report. A note that names a
machine-local absolute path (`/Users/…`, `/home/…`, `/private/…`, a drive letter, or a UNC path) is replaced with
`needs a person` and reported with `migration-proof-card.note`, so the item stays visible without leaking the path.

## Diagnostics

Every diagnostic is a stable code, one sentence, and a position in the input report:

| Code | Severity | Meaning |
| --- | --- | --- |
| `migration-proof-card.report` | error | A manual file's source is not a relative path, so the card is refused. |
| `migration-proof-card.note` | warning | A note named a machine-local absolute path; the item stays and its note is replaced. |

An error refuses the card and returns no card; a warning keeps the card and marks what was replaced.

## Fixtures

`test/fixtures/verified-change/migration-proof-card/` holds a real plain import and its expected results:

| Fixture | Expected |
| --- | --- |
| `source/` | Two pages, one copied asset, and one unsupported `archive/legacy.doc` that needs a person. |
| `input.json` | The accuracy and coverage reports the plain importer computes for `source/`, plus the four public paths. |
| `card.json` | The exact canonical card: `complete: false`, one unresolved manual item, `unsupported` `1` before and `0` after. |
| `refused.json` | The same reports with a machine-local manual source: refused with `migration-proof-card.report`. |
| `expected.json` | The pinned version, card file, manual item, coverage totals, and refused code. |

`test/migration-proof-card-spec.test.ts` recomputes `input.json` from `source/` with the real importer and checks
that `card.json` is canonical and names the manual item. `test/import-proof-card.test.ts` covers the builder,
deterministic ordering, withholding, and note replacement. `test/verified-change/migration-proof-card.test.ts`
(`acc-030-migration-proof-card`) compiles the package and runs the same fixture from the installed artifact, so an
absent or unexecuted case fails the release gate.

## Conformance

A producer conforms when the card it builds from the fixture's reports is byte-identical to `card.json`, and when a
machine-local manual source is refused with the recorded code. A consumer conforms when it reads the JSON and
agrees on `complete`, the counts, and the unresolved list without importing the engine. Conformance is claimed only
for the fields the fixtures exercise. Registering this scenario in the release ledger happens with the release epic,
which owns `release/scope.json`; this note and the acceptance test are the ledger evidence until then.
