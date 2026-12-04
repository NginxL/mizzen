# Public Change Conformance

Status: version 1, specified for 0.3.0 (`030-change-conformance`, #1605, #1610, #1613). This note fixes the
public contract; the runner compiles into the package behind `mizzen conformance`.

A conformance run answers one question: does every checked-in fixture still produce the outcome its manifest
declares? The manifest and fixtures are plain JSON. The runner reads the installed package's own parsers, writes
nothing, and never reaches the network.

A missing fixture and a case no runner can execute are failures. Neither is reported as passed, and neither is
omitted from the report, so a release cannot claim conformance it did not run.

## Version boundary

`CHANGE_CONFORMANCE_VERSION` is `1`, exported from `@velella/mizzen/contracts` and written as `version` on the
manifest and the report. Additive fixture fields keep version 1; a change to what an expectation means, to the
case order, or to a status bumps it.

The manifest's `kind` and `expectation` are open strings in the schema. Version 1 runs the values named below; an
unknown value is `unexecuted`, so a newer manifest cannot pass by naming a check this build does not have.

The contract types live in `src/contracts/verification.ts` and are type-only. The runner lives in
`src/verification/conformance.ts`, so the package entry stays `version` only and no engine module becomes public by
landing beside it.

## Command

```text
mizzen conformance <manifest.json> [--format markdown|json]
```

- The manifest is read from the path given; fixtures are read relative to the manifest, with forward slashes and no
  `..` segment.
- `--format markdown` is the default. `--format json` writes canonical JSON with one trailing LF.
- Exit `0` when every case passed, `1` when any case failed, was missing, or was unexecuted, and `2` when the
  manifest cannot be read, is not JSON, or does not match the version-1 schema.
- The same manifest and fixtures give byte-identical output in both formats.

## Manifest

```ts
interface ChangeConformanceManifest {
  readonly version: 1;
  readonly cases: readonly ChangeConformanceCase[];
}

interface ChangeConformanceCase {
  readonly id: string;              // lowercase words joined by dashes, unique
  readonly kind: string;            // `envelope` or `bundle` in version 1
  readonly expectation: string;     // see the expectations below
  readonly fixture: string;         // path relative to the manifest
  readonly codes?: readonly string[]; // stable codes the fixture must report
}
```

A manifest with no case, a duplicate id, an unknown key, or an escaping fixture path is refused whole with
`change-conformance.*` problems and no report.

An `envelope` fixture is one ChangeEnvelope document, parsed by `parseChangeEnvelope`. A `bundle` fixture is an
object with `document`, one PortableKnowledgeBundle manifest, and `files`, a map from entry path to UTF-8 text,
verified by `verifyPortableKnowledgeBundle`.

## Expectations

| Expectation | Passes when |
|---|---|
| `valid` | the public check accepts the fixture and reports no problem |
| `invalid` | the public check refuses the fixture with at least one problem |
| `tampered` | a refusal names a tamper code: `change-envelope.id`, `change-envelope.snapshot-id`, `knowledge-bundle.digest`, or `knowledge-bundle.content-mismatch` |
| `visibility-restricted` | a bundle verifies, its policy is not public, and every entry is `restricted`; no entry content is copied into the report |
| `version-mismatch` | a refusal names a version code: `change-envelope.version` or `knowledge-bundle.version` |

When a case names `codes`, every named code must appear in the observed codes. A case that meets its expectation
but misses a named code fails, so a refusal for the wrong reason is not a pass.

## Report

```ts
interface ChangeConformanceReport {
  readonly version: 1;
  readonly cases: readonly ChangeConformanceCaseResult[]; // sorted by id
  readonly passed: boolean;
}

interface ChangeConformanceCaseResult {
  readonly id: string;
  readonly kind: string;
  readonly expectation: string;
  readonly fixture: string;
  readonly status: "passed" | "failed" | "missing" | "unexecuted";
  readonly codes: readonly string[];   // sorted, unique
  readonly problems: readonly { path, code, message }[];
}
```

`missing` means the fixture path is absent. `unexecuted` means the case names a kind or expectation this runner
does not implement. A fixture that is present but is not JSON, or whose bundle wrapper is malformed, is `failed`
with `change-conformance.invalid-fixture`. Every one of these statuses makes `passed` false and the command exit
`1`.

The report carries case ids, fixture paths, stable codes, and positioned problems. It never copies fixture content,
so a restricted entry's bytes cannot leak through a conformance run.

The Markdown form is a header, the version and result, and a table with one row per case in id order. The JSON form
is the report above as canonical JSON.

## Diagnostics

| Code | Reported at | When |
|---|---|---|
| `change-conformance.missing` | the case | the manifest names a fixture file that is absent |
| `change-conformance.unexecuted` | the case | the case names a kind or expectation this build does not run |
| `change-conformance.invalid-fixture` | the case | the fixture is not JSON, or a bundle wrapper has no `document` or non-text `files` |
| `change-conformance.mismatch` | the case | the observed outcome or codes do not meet the declared expectation |
| `change-conformance.missing` | the manifest pointer | a required manifest field is absent |
| `change-conformance.version` | `/version` | the manifest is not version 1 |
| `change-conformance.unknown-key` | the manifest pointer | the manifest carries a key version 1 does not name |
| `change-conformance.duplicate-id` | `/cases/<i>/id` | two cases share an id |
| `change-conformance.invalid-manifest` | the manifest pointer | another shape or value is invalid |

## Fixtures

`test/fixtures/verified-change/change-conformance/` holds the representative cases:

| Fixture | Expected |
|---|---|
| `valid-envelope.json` | a complete envelope parses, with no problem |
| `invalid-envelope.json` | the missing base is refused at `/base` with `change-envelope.missing-base` |
| `tampered-envelope.json` | a supplied base id that differs from the file hashes is refused with `change-envelope.snapshot-id` |
| `restricted-bundle.json` | a non-public bundle with only restricted entries verifies; the report copies none of its content |
| `version-mismatch.json` | envelope version 2 is refused at `/version` with `change-envelope.version` |
| `change-conformance.json` | the version-1 manifest naming all five cases |
| `expected.json` | the passed report's version, result, and per-case status and codes |

`test/verified-change/change-conformance.test.ts` (`acc-030-change-conformance`) compiles the package into a
temporary folder and runs the same manifest from a clean project outside the repository, in both formats. It also
proves that an absent fixture and an unexecuted case fail. `test/change-conformance.test.ts` covers the runner
directly.

An absent or unexecuted case leaves the release scope entry unproven; this note is the ledger evidence until the
case is registered in `release/scope.json` with the release cut.
