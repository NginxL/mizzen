# Provenance Interoperability

Status: version 1, specified for 0.3.0 (`030-provenance-interop`, #1603, #1608, #1611). This note fixes the
public contract; the mapper compiles into the package as `dist/verification/proof.js`, and the input schema ships
at `schema/provenance-interop.schema.json`.

A build is portable when another team can read where it came from and what it produced with a standard reader.
This adapter maps the stable source identity, builder, input snapshot, and artifact digests to an in-toto
Statement v1 whose predicate is SLSA provenance v1. Producing one needs no engine pipeline, network, clock, or
hidden producer state.

The statement is the in-toto envelope; the SLSA provenance v1 predicate is its payload. A consumer reads the
same bytes with any in-toto reader that understands the SLSA v1 predicate type.

## Version boundary

- The input `version` is `1`, the only version this release writes and reads. Any other value is refused with
  `provenance.version`.
- Version 1 owns the field names below. A document that carries a field version 1 does not name is refused with
  `provenance.unknown-key`.
- The output `_type` is `https://in-toto.io/Statement/v1` and `predicateType` is
  `https://slsa.dev/provenance/v1`. Both are fixed.
- Additive input fields would keep version 1 only when the mapped statement stays byte-identical for an input
  that omits them. A change to what a field means, or to the statement shape, bumps the version.
- Compatibility is claimed only for the fields the fixtures exercise. A reader must not infer a SLSA field this
  adapter does not write.

## Input shape

`buildProvenanceStatement(value)` accepts:

| Field | Required | Meaning |
| --- | --- | --- |
| `version` | yes | `1`. |
| `source.identity.id` | yes | Stable repository id, lowercase words joined by dashes, as in the Source Identity contract. |
| `source.identity.commit` | yes | The pinned commit: 7 to 64 lowercase hexadecimal characters. |
| `source.identity.build` | yes | The SHA-256 build hash of that commit. |
| `source.snapshot` | yes | The input snapshot id every artifact was built from, a lowercase SHA-256. |
| `builder.id` | yes | A stable builder URI such as `https://build.example.org/mizzen`, never a local folder. |
| `artifacts` | yes | One or more `{ name, sha256 }` produced artifacts. A name is unique after trimming. |

`source` is the same `RepositorySnapshot` shape the Portable Knowledge Bundle uses, so one build description
feeds both documents without a second vocabulary. Artifact names are subject names, not host paths.

## Output shape

The mapper returns exactly one of:

- the `ProvenanceStatement`: an in-toto Statement v1 with a SLSA provenance v1 predicate;
- a list of `{ path, code, message }` problems and no statement.

The statement writes:

| Field | Value |
| --- | --- |
| `subject[]` | Every artifact, sorted by name, as `{ name, digest: { sha256 } }`. |
| `predicate.buildDefinition.buildType` | `https://velella.sh/mizzen/provenance/v1`. |
| `predicate.buildDefinition.externalParameters.source` | `{ repository, commit, build }` from the input identity. |
| `predicate.buildDefinition.externalParameters.snapshot` | `{ id }` from the input snapshot. |
| `predicate.buildDefinition.resolvedDependencies[]` | The repository at its commit, then the input snapshot, in that fixed order. |
| `predicate.runDetails.builder` | `{ id }` from the input builder. |

The statement records no invocation time, machine name, local path, or process id. Two producers that supply
the same fields in a different artifact order write the same bytes.

## Canonical representation

`canonicalProvenanceStatement(statement)` is the text a producer writes and a consumer hashes:

- object keys sorted by code point at every level;
- `subject` sorted by name;
- `resolvedDependencies` in the fixed repository-then-snapshot order;
- no insignificant whitespace, no trailing spaces, exactly one trailing LF;
- no timestamps, host names, or paths outside the document.

## Diagnostics

Problems use a JSON Pointer to the offending value, a stable code, and one sentence that says what to write
instead. Shape problems are reported before the duplicate-name check; all shape problems are reported, not only
the first.

| Code | When |
| --- | --- |
| `provenance.missing` | A required field is absent. |
| `provenance.type` | A value has the wrong JSON type. |
| `provenance.unknown-key` | The document carries a field version 1 does not name. |
| `provenance.version` | `version` is not 1. |
| `provenance.invalid-source` | A repository id, commit, build hash, or snapshot id is malformed. |
| `provenance.invalid-builder` | `builder.id` is empty or not a URI. |
| `provenance.invalid-artifact` | An artifact name is empty after trimming, or a digest is not a lowercase SHA-256. |
| `provenance.duplicate-artifact` | Two artifacts share a name after trimming. |
| `provenance.no-artifacts` | `artifacts` is empty, so the statement would have no subject. |

## Fixtures

`test/fixtures/verified-change/provenance-interop/` holds the representative cases:

| Fixture | Expected |
| --- | --- |
| `input.json` | Maps to the bytes in `expected.statement.json`; `expected.json` names which fields are claimed. |
| `invalid-input.json` | Refused with unknown key, version, source, builder, and artifact problems at their pointers. |
| `duplicate-artifact.json` | Refused with `provenance.duplicate-artifact` at the second name. |

`test/provenance-interop.test.ts` checks the schema, the fixtures, the mapping, deterministic artifact order,
and the diagnostic positions directly. `test/verified-change/provenance-interop.test.ts`
(`acc-030-provenance-interop`) compiles the package and reads the mapped statement with an independent reader
that does not import the engine.

## Compatibility claims

The checked-in fixture exercises exactly these fields, recorded in `expected.json` as `compatibility`:

- the in-toto statement `_type` and `predicateType`;
- every `subject[].name` and `subject[].digest.sha256`;
- the SLSA `buildType`;
- the source `repository`, `commit`, and `build`;
- the snapshots `snapshot.id`;
- each resolved dependency's `name`, `digest.gitCommit`, and `digest.sha256`;
- the builder `id`.

A claim outside this list, such as `runDetails.metadata` or `byproducts`, is not made: the adapter writes no
clock and no byproduct, so a consumer must treat those fields as absent rather than infer them.

## Conformance

A producer conforms when an independent implementation maps the same input to the canonical bytes and an
independent reader resolves every compatibility claim. A consumer conforms when it reads the statement offline,
checks the artifact digests, and refuses an input with a malformed source, builder, snapshot, or artifact
digest. The release gate runs the same installed-package case from the tarball, so an absent or unexecuted case
fails the gate instead of silently dropping the claim.
