# Public reproducibility challenge

Status: version 1, specified for 0.3.0 (`030-reproducibility-challenge`, #1557, #1659, #1662, #1667). This note fixes
the public contract; the builder and renderers compile into the package as `dist/reproduce/comparison.js`, and the
types ship from `@velella/mizzen/contracts` with `REPRODUCIBILITY_COMPARISON_VERSION`.

Two isolated builds are only reproducible when a reader can compare what each one read, how it was configured, the
tools and environment it ran in, and the bytes it wrote. The comparison is that public artifact: one canonical JSON
document and one HTML page built from two build records and the input and output paths a report may name.

The comparison reuses the existing build record that `mizzen build --diagnose` writes. It adds no second build format:
`reproducibilityBuildOf(report, id)` turns a `BuildReport` into a build record, and the record keeps only what the
comparison needs. A record is never re-derived from the site; the caller hands in what the build recorded.

Building is deterministic and offline: the same input gives the same JSON and HTML bytes, with no clock, network read,
environment value, or absolute path deciding anything.

## Version boundary

- `REPRODUCIBILITY_COMPARISON_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 owns the field names below. A top-level field version 1 does not name is refused with
  `reproducibility-comparison.unknown-key` instead of being guessed or dropped.
- The input reads build records whose output digests come from the build report format version 1
  (`BUILD_REPORT_FORMAT`). This contract versions the comparison, not the build record; a build record with another
  format is refused by the reader before it reaches this builder.
- An additive field keeps version 1. A change to what `reproduced` means, to how the first difference is chosen, or to
  an existing field bumps the version.

The contract types live in `src/contracts/reproducibility.ts` and are type-only. The package entry stays `version`
only and the public subpaths stay `.`, `./contracts`, `./reports`, and `./package.json`. A consumer imports the
compiled module from the installed package, as the acceptance test does:

```ts
import { createReproducibilityComparison, reproducibilityComparisonJson, reproducibilityComparisonHtml } from "./node_modules/@velella/mizzen/dist/reproduce/comparison.js";
```

## Input shape

`createReproducibilityComparison(input)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `builds` | yes | Exactly two build records; they are sorted by `id`, so input order changes nothing. |
| `public` | yes | The input and output paths a public artifact may name. Every other differing path is withheld. |

Each build record has:

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | yes | A non-empty id, unique in one input, such as `clean-a`. |
| `inputs` | yes | `{ locks, data, content }`, each a map of relative path to SHA-256. |
| `config` | yes | `{ sha256 }`, plus `referenceDate` when the build pinned a `YYYY-MM-DD` day. |
| `tools` | yes | `{ mizzen, node, theme: { name, version } }`. |
| `environment` | yes | `{ timezone, locale }`, plus `lang` and `sourceDateEpoch` when the build recorded them. |
| `outputs` | yes | `{ hash, files }`: the whole-output digest and every published file's digest. |

Every digest is 64 lowercase hexadecimal characters. Every path is relative, uses forward slashes, and has no empty,
`.` or `..` segment, so a shared report can never name a file outside the site root. The digest of the whole output is
compared as well as each file: two builds whose file maps happen to agree but whose whole-output hash differs are a
divergence.

## Output shape

The builder returns exactly one of:

- a `ReproducibilityComparison` with every list sorted;
- a list of `{ path, code, message }` problems, and no report.

The report carries `version`, `format` (`"mizzen-reproducibility-comparison"`), `id`, `builds`, `verdict`, `reason`,
`first`, `differences`, and `withheld`.

- `id` is derived, never authored. It is the SHA-256 of the canonical report without `id`.
- `builds` is sorted by id. Each entry has the build `id`, a `receipt`, and the build's whole `outputs` digest. The
  receipt is the SHA-256 of the canonical build record, so a reader can recompute it from the record it names.
- `verdict` is `reproduced` exactly when every locked input digest, the config digest and reference date, the tool
  values, and every output digest agree. It is `diverged` otherwise. Two different bytes are never called `reproduced`.
- `reason` is one sentence saying what the verdict rests on. For a divergence it names the first public difference;
  when every differing path is withheld it says so instead of leaking one.
- `first` is the first difference a public artifact may name, in category then path order. It is absent when the
  builds are `reproduced` or when every difference is withheld.
- `differences` lists every public differing value with its category (`inputs`, `config`, `tools`, `environment`, or
  `outputs`), its path, and the two values when both sides have one. It is sorted by category order then path.
- `withheld` counts the differing values left out because their path is not public. The count never names the path.

An environment-only difference is reported in `differences` but does not by itself make the verdict `diverged`: the
same bytes from the same locked inputs are reproducible whatever the host time zone. The difference stays visible so a
reader can still see it, and a time zone that does change an output digest produces both an environment and an outputs
difference, so the divergence is attributable.

## Public filtering

Only input and output paths named in `public` are rendered. A differing path outside the selection is counted in
`withheld` and never printed, including in `first` and `reason`. An input field such as `config.sha256`, an
environment field such as `timezone`, and the whole-output digest `outputs.hash` are not file paths and are always
public, because they carry a digest or a fixed label instead of a site path. Tool values are public for the same reason.

## Canonical representation and rendering

`reproducibilityComparisonJson(report)` is the text a producer writes and a consumer hashes: canonical JSON with
object keys sorted at every level, no insignificant whitespace, and exactly one trailing LF.

`reproducibilityComparisonHtml(report)` is one deterministic page. It prints the verdict, the two build receipts and
output digests, the first difference, and every public difference, and it prints the withheld count. Text and
attributes are escaped. The HTML carries no script, no stylesheet, no external resource, and no path outside `public`.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, and one sentence that says what to write instead.

| Code | When |
| --- | --- |
| `reproducibility-comparison.version` | `version` is not 1, or the input is not an object. |
| `reproducibility-comparison.unknown-key` | A top-level field version 1 does not name. |
| `reproducibility-comparison.type` | `builds` or `public` has the wrong JSON type. |
| `reproducibility-comparison.builds` | `builds` does not hold exactly two records, or two records share an id. |
| `reproducibility-comparison.build` | A build record lacks a non-empty id or one of the five required sections. |
| `reproducibility-comparison.digest` | A value that must be a SHA-256 is not 64 lowercase hexadecimal characters. |
| `reproducibility-comparison.path` | An input or output path is absolute, uses backslashes, or escapes with `..`. |
| `reproducibility-comparison.config` | `referenceDate` is not a single `YYYY-MM-DD` day. |
| `reproducibility-comparison.environment` | An environment field is empty or not a string. |
| `reproducibility-comparison.duplicate-public` | `public` names one path twice. |

The builder reports every problem it finds before deciding; shape problems stop report building, because a report over
a guessed shape would not be the one a consumer reads. Problems are sorted by path, then code, then message.

## Fixtures

`test/fixtures/verified-change/reproducibility-challenge/` holds the representative cases:

- `input.json` — two isolated builds of the same site with the same locked inputs, tool versions, environment, and
  output digests. The comparison is `reproduced` and names no difference.
- `input-diverged.json` — the same two builds with one pinned content input changed, so the output digest differs
  too. The comparison is `diverged`, and the first difference is the `inputs` path that changed.
- `input-environment.json` — identical locked inputs and files but a different time zone and whole-output digest. The
  first difference is the `environment` value, so a host difference that changes the bytes is attributable.
- `input-invalid.json` — one build instead of two, a digest that is not a SHA-256, an escaping path, a repeated public
  path, and a bad reference date; the positioned diagnostics.
- `comparison.json` and `comparison.html` — the success report exactly as the two renderers write it.
- `expected.json` — the pinned verdict, reasons, first difference, receipts, and the diagnostics each invalid variant
  must produce.

`test/reproducibility-comparison-spec.test.ts` checks the fixtures against the contract without calling the
implementation. `test/reproducibility-comparison.test.ts` covers two real paired isolated builds, the divergence a
changed pinned input causes, the environment attribution, public withholding, deterministic ordering, and every
diagnostic. `test/verified-change/reproducibility-challenge.test.ts` is case `acc-030-reproducibility-challenge`: it
compiles the package into a temporary folder, copies the fixtures to a clean project, imports the compiled module, and
reproduces the checked-in JSON and HTML bytes and the positioned diagnostics. An absent or unexecuted case fails the
release gate.

Registering this scenario in `release/scope.json` happens with the release epic, which owns the ledger; this note and
the installed acceptance case are the ledger evidence until then.
