# Public Release Evidence Pack

Status: version 1, specified for 0.3.0 (`030-release-evidence-pack`, #1556, #1658, #1661, #1666). This note fixes the
public contract; assembly and verification compile into the package as `dist/verification/release-evidence.js`.

A release is shareable when someone outside the project can read one document, download the files it names, and decide
for themselves whether the tarball, its provenance, and its docs and code checks agree. The pack carries that
document: the release version and commit, an in-toto Statement v1 with SLSA provenance v1 for the tarball, every check
by the SHA-256 of what it printed, and every carried file by relative path, byte length, and SHA-256.

The pack is plain JSON plus the files it names. Verification reads bytes, never evaluates them, and needs no engine
state, network, clock, or signing key: a consumer checks the pack against the tarball and attestation it actually
downloaded and against the checks its own policy requires.

## Terms

- **Pack** is `release-evidence-pack.json`: one versioned document naming the release, provenance, checks, and files.
- **Artifact** is one file the pack carries: the `tarball` built for the release, or an `attestation` document for it.
- **Check** is one docs or code check, recorded with the SHA-256 of its output; the raw output is never carried.
- **Required** is the check id list the pack itself demands. A consumer policy may demand more.
- **Verification** is reading the pack, hashing the supplied files, comparing every digest and the provenance subject
  set, and requiring every check the consumer names to have passed.

## Version boundary

`RELEASE_EVIDENCE_PACK_VERSION` is `1`, exported from `@velella/mizzen/contracts` and written as `version` on every
pack and result. Additive artifact kinds, check kinds, or result fields keep version 1; a change to what a field means,
to an existing diagnostic code, or to the canonical bytes bumps it. A pack with another version is refused, not
migrated.

The contract types live in `src/contracts/release-evidence.ts` and are type-only. Assembly and verification live in
`src/verification/release-evidence.ts`, so the package entry stays `version` only and no engine module becomes public
by landing beside it.

## Input

```ts
interface ReleaseEvidencePackInput {
  readonly release: { readonly version: string; readonly commit: string };
  readonly provenance: {
    readonly version: 1;
    readonly source: RepositorySnapshot; // identity and snapshot, the same shape provenance uses
    readonly builder: { readonly id: string };
  };
  readonly checks: readonly {
    readonly id: string;
    readonly kind: "code" | "docs";
    readonly status: "passed" | "failed" | "skipped" | "unrun";
    readonly output: string | Uint8Array; // hashed; never copied into the pack
  }[];
  readonly required: readonly string[];
  readonly artifacts: readonly {
    readonly name: string;
    readonly kind: "attestation" | "tarball";
    readonly path: string;
    readonly content: string | Uint8Array; // hashed; the pack names the file, it does not embed it
  }[];
}
```

`createReleaseEvidencePack(input)` maps `source`, `builder`, and the tarball digests with the existing
`buildProvenanceStatement`, so the pack's provenance is the same in-toto/SLSA document an independent reader already
understands. The producer does not write artifact digests twice: the statement's subjects are the tarballs the input
carries.

`commit` is 7 to 64 lowercase hexadecimal characters. A check `id` is non-empty and unique. An artifact `name` is
non-empty and unique, and `path` is relative, `/`-separated, with no empty, `.`, or `..` segment, no backslash, and no
drive letter, so a public pack names no local absolute path. Content is hashed as bytes; a string is UTF-8. A pack must
carry at least one `tarball`.

## Output

```ts
interface ReleaseEvidencePack {
  readonly version: 1;
  readonly format: "mizzen-release-evidence-pack";
  readonly release: { readonly version: string; readonly commit: string };
  readonly provenance: ProvenanceStatement; // in-toto Statement v1, SLSA provenance v1
  readonly checks: readonly ReleaseEvidenceCheck[];   // sorted by id
  readonly required: readonly string[];               // sorted by id
  readonly artifacts: readonly ReleaseEvidenceArtifact[]; // sorted by name
}

interface ReleaseEvidenceArtifact {
  readonly name: string;
  readonly kind: "attestation" | "tarball";
  readonly path: string;
  readonly sha256: string; // lowercase SHA-256 of the file bytes
  readonly bytes: number;
}

interface ReleaseEvidenceCheck {
  readonly id: string;
  readonly kind: "code" | "docs";
  readonly status: "passed" | "failed" | "skipped" | "unrun";
  readonly output: string; // lowercase SHA-256 of the check's output
}
```

`canonicalReleaseEvidencePack(pack)` is the text a producer writes: canonical JSON with sorted keys and arrays that are
already in contract order, and exactly one trailing LF. The same input gives the same bytes on every platform, in any
input array order.

## Verification

```ts
verifyReleaseEvidencePack(value: unknown, input: unknown): ReleaseEvidenceVerification

interface ReleaseEvidenceVerificationInput {
  readonly required: readonly string[];               // the consumer's policy
  readonly files: Readonly<Record<string, Uint8Array>>; // actual bytes, keyed by the pack's path
}

interface ReleaseEvidenceVerification {
  readonly version: 1;
  readonly ok: boolean;                                // true exactly when problems is empty
  readonly release?: { readonly version: string; readonly commit: string };
  readonly artifacts: readonly {
    readonly name: string;
    readonly path: string;
    readonly sha256: string;
    readonly bytes: number;
    readonly matches: boolean;
  }[];
  readonly problems: readonly ReleaseEvidencePackProblem[];
}
```

Verification first reads the pack document and checks its shape and cross-field rules. It then compares every
declared file against the bytes the consumer supplies under the same relative path, and requires every check id in the
consumer's policy to be present and `passed`. `ok` is true exactly when no problem was reported; an absent file, a
changed byte, or a check that lost its `passed` status never becomes a pass.

The provenance statement's subjects must be exactly the tarballs the pack carries, by name and SHA-256. An extra
subject or a tarball without one is refused, so a pack cannot claim provenance for a file it does not carry.

## Diagnostics

Problems keep the existing `{ path, code, message }` shape and JSON Pointer. Structural problems come first, then
cross-field rules, then the supplied files and policy, so a fixture reports the same order everywhere.

| Code | Reported at | When |
|---|---|---|
| `release-evidence-pack.invalid` | `""`, `/input`, `/input/files` | the pack or the verification input is not an object, or a required object is missing |
| `release-evidence-pack.unknown-key` | the unknown field's pointer | a field the contract does not name |
| `release-evidence-pack.version` | `/version` | the pack is not version 1 |
| `release-evidence-pack.format` | `/format` | the format is not `mizzen-release-evidence-pack` |
| `release-evidence-pack.release` | `/release/version`, `/release/commit` | the version is empty or the commit is not 7 to 64 lowercase hex |
| `release-evidence-pack.provenance` | `/provenance` and the mapper's pointer | the provenance input or the pack's statement has the wrong `_type`, `predicateType`, `predicate`, or subject shape; the mapper's code and message are mapped to this pack code |
| `release-evidence-pack.check` | `/checks/<i>/id`, `/kind`, `/status`, `/output` | an id is empty or repeated, a kind or status is unknown, or an output is not hashable |
| `release-evidence-pack.artifact` | `/artifacts/<i>/name`, `/kind`, `/path`, `/sha256`, `/bytes` | a name is empty or repeated, a kind is unknown, a path is absolute or leaves the pack, or a digest or length is malformed |
| `release-evidence-pack.artifacts` | `/artifacts` | the pack carries no tarball |
| `release-evidence-pack.required` | `/required`, `/required/<i>` | a required id is empty, repeated, or not a string |
| `release-evidence-pack.missing-check` | `/required/<i>` | a required id has no recorded check |
| `release-evidence-pack.check-failed` | `/checks/<i>/status` | a required check is `failed` |
| `release-evidence-pack.check-incomplete` | `/checks/<i>/status` | a required check is `skipped` or `unrun` |
| `release-evidence-pack.provenance-subject` | `/artifacts/<i>`, `/provenance/subject/<i>` | a tarball has no provenance subject, or the statement names a digest the pack does not carry |
| `release-evidence-pack.artifact-missing` | `/artifacts/<i>` | the consumer supplied no bytes at the declared path |
| `release-evidence-pack.artifact-mismatch` | `/artifacts/<i>/sha256` | the supplied bytes differ in digest or length |

## Fixtures

`test/fixtures/verified-change/release-evidence-pack/` holds the representative cases:

| Fixture | Expected |
|---|---|
| `input.json` | The producer input: release, provenance source and builder, two passed checks, and two artifact references. |
| `tarball/velella-mizzen-0.2.8.tgz`, `attestation/build.provenance.json` | The carried bytes; each hashes to the digest in `expected.pack.json`. |
| `expected.pack.json` | The canonical pack the input assembles: provenance subjects are the tarball, checks are sorted with output hashes, artifacts are sorted by name. |
| `tampered.tgz` | One changed candidate tarball; verifying it reports `release-evidence-pack.artifact-mismatch` at the tarball's `/sha256`. |
| `required-extra.json` | A consumer policy that also requires `check:security`; verifying the pack reports `release-evidence-pack.missing-check` at `/required/2`. |

The contract is pinned by `test/release-evidence-pack-contract.test.ts` without calling the implementation. Assembly,
reading, verification, and each diagnostic are covered by `test/release-evidence-pack.test.ts`. The installed case is
`acc-030-release-evidence-pack` in `test/verified-change/release-evidence-pack.test.ts`.

## Compiled evidence

`node --test test/verified-change/release-evidence-pack.test.ts` compiles the package with `tsconfig.build.json` into a
temporary folder, links the schema and dependency folder the provenance mapper reads, and imports
`verification/release-evidence.js` from it as a consumer of the artifact does, then reports:

```text
✔ #1666 the installed package verifies the candidate pack offline from the checked-in bytes
✔ #1666 the installed package detects a tarball changed after the pack was written
✔ #1666 the installed package detects a required check the pack lost
✔ #1666 the installed package assembles the same canonical bytes in any input order
```

The installed case id is `acc-030-release-evidence-pack`. A `tampered.tgz` that differs from the packed tarball reports
`release-evidence-pack.artifact-mismatch` at `/artifacts/1/sha256`, and a consumer policy naming `check:security`
reports `release-evidence-pack.missing-check` at `/required/2`.

## Conformance

A producer conforms when an independent implementation writes the same canonical pack, with the tarball as the single
provenance subject and each check's output hashed. A consumer conforms when it reads the checked-in pack offline and
detects a changed tarball and a required check the pack does not carry, with the codes above. Conformance is claimed
only for the fields and cases the fixtures exercise.

An absent or unexecuted case leaves the release scope entry unproven; this note and the acceptance test are the ledger
evidence until the case is registered in `release/scope.json` with the release cut.
