# Stable source identity

Status: implemented for 0.3.0 (`030-source-identity-spec`, #1532, #1582, #1587, #1592). This note fixes the public
contract; the engine is not part of it.

A source reference must name the same thing after a repository moves to another folder, a display name changes, or a
host mirror is renamed. An identity therefore carries only what the source declares: a namespace, a repository id, a
pinned commit, and the path, symbol, block start, or record id inside it. It never carries an absolute path, a folder
name, or a display name.

## Terms

- **Namespace** is a repository address, lowercase words joined by dashes, such as `velella-sh-mizzen`. Two
  repositories that claim one namespace are a collision.
- **Repository id** is lowercase words joined by dashes, such as `mizzen`; it never contains `/`, so an identity parses
  from its left.
- **Commit** is the pinned commit: 7 to 64 lowercase hexadecimal characters.
- **Host root** is the absolute folder a checkout happens to sit in. It is used to find a reference's repository and
  is never written into an identity.
- **Source span** is a `SourcePos`: a path relative to the repository root, and 1-based inclusive lines and columns.
- **Reference** is the place a page or a file names a source. Its own span is where a rejection is reported.

## Identity grammar

`<namespace>/<repository>@<commit>` is the base of every kind.

| Kind | Identity | What it names |
|---|---|---|
| `repository` | `<namespace>/<repository>` | the repository, at any commit |
| `commit` | `<namespace>/<repository>@<commit>` | one pinned snapshot |
| `path` | `<base>:<path>` | a file in that snapshot |
| `symbol` | `<base>:<path>#<symbol>` | one exported symbol of that file |
| `block` | `<base>:<path>:<line>:<column>` | one block, named by the start of its span |
| `record` | `<base>:<path>!<record>` | one data record |

`<path>` is relative to the repository root, uses `/` on every platform, and may not be absolute or contain `..`.
A block identity matches the engine's existing block id, so two builds of one source never rename a block. A symbol,
block, or record reference extends a path, so its `path` field is carried in the result as well.

## Version boundary

`SOURCE_IDENTITY_VERSION` is `1`. The version is part of the report as `format`. Additive kinds or fields keep
version 1; a change to the grammar, to what a kind means, or to the meaning of an existing field bumps it. The
contract types live in `src/contracts/source.ts` and are type-only; the resolver and its version live in
`src/source/identity.ts`, so the package entry stays `version` only and no engine module becomes public by landing
beside it.

## Input

```ts
interface SourceIdentityInput {
  readonly repositories: readonly SourceRepository[];
  readonly references?: readonly SourceReferenceInput[];
}

interface SourceRepository {
  readonly namespace: string;
  readonly id: string;
  readonly commit: string;
  readonly root: string;      // absolute host folder; never part of an identity
  readonly display?: string;  // readable name; never part of an identity
  readonly pos: SourcePos;    // where the declaration is written, for diagnostics
}

interface SourceReferenceInput {
  readonly file: string;      // absolute host path; used only to find the repository
  readonly pos: SourcePos;    // repo-relative file and span where the reference is written
  readonly target?: SourceIdentityTarget;
}

interface SourceIdentityTarget {
  readonly kind?: "repository" | "commit" | "path" | "symbol" | "block" | "record"; // default: path
  readonly path?: string;     // repo-relative; default: pos.file
  readonly symbol?: string;
  readonly block?: { readonly line: number; readonly column: number };
  readonly record?: string;
}
```

`references` may be omitted. A reference whose `file` sits below more than one repository root resolves to the
deepest root, so a repository checked out inside another is the more specific match. Two checkouts with the same
namespace, repository, and commit are aliases of one identity; the same namespace with another id or commit is a
collision.

## Output

```ts
interface SourceIdentityReport {
  readonly format: 1;
  readonly identities: readonly SourceIdentity[]; // sorted by id, one per distinct id
  readonly problems: readonly SourceIdentityProblem[]; // sorted by position, then code, then message
}

interface SourceIdentity {
  readonly id: string;
  readonly kind: SourceIdentityKind;
  readonly namespace: string;
  readonly repository: string;
  readonly commit: string;
  readonly path?: string;
  readonly symbol?: string;
  readonly block?: string; // `line:column`
  readonly record?: string;
  readonly pos: SourcePos; // where the reference is written
}

interface SourceIdentityProblem {
  readonly code: SourceIdentityProblemCode;
  readonly severity: "error";
  readonly message: string;
  readonly pos: SourcePos; // the reference's or declaration's span
}
```

Two runs over the same input return the same report, in the same order. If two references produce one id, the
earlier one by position supplies `pos`; the id appears once. Iteration order of the caller's arrays never changes
the result.

## Positioned diagnostics

The resolver fails closed: a rejected reference produces no identity.

| Code | Reported at | When |
|---|---|---|
| `source.invalid-repository` | the declaration's `pos` | a namespace or id is not lowercase dashes, a commit is not 7 to 64 lowercase hex, a root is not absolute, or `pos` is not a valid span |
| `source.invalid-reference` | the reference's `pos` | the file is not an absolute host path, `pos` is not a valid span, a path leaves the repository, or a symbol, block, or record field is missing or invalid |
| `source.namespace-collision` | the later declaration's `pos` and the reference's `pos` | two repositories claim one namespace with a different id or commit; references inside that namespace are not resolved |
| `source.ambiguous-path` | the reference's `pos` | one file path is claimed by more than one repository at the same depth |
| `source.unknown-path` | the reference's `pos` | no repository root contains the reference's file |

Every problem is an error; a consumer must not read an empty `identities` list as success without reading
`problems`.

## Fixture and expected results

`test/fixtures/verified-change/source-identity-spec/` holds the representative host and its expected reports:

- `host.json` and `expected.json`: two repositories, seven references covering all six kinds, and no problem.
- `moved-host.json`: the same two repositories at other roots and with other display names; the identity report is
  byte-identical to `expected.json`.
- `collision.json` and `expected-collision.json`: one namespace claimed by two repositories; two
  `source.namespace-collision` diagnostics, at the reference and at the later declaration, and no identity.
- `ambiguous.json` and `expected-ambiguous.json`: two repositories at one root; one `source.ambiguous-path`
  diagnostic at the reference and no identity.

The contract is exercised by `test/source-identity-spec.test.ts` from the source tree, and by
`test/verified-change/source-identity-spec.test.ts` from the compiled package artifact. The installed case id is
`acc-030-source-identity-spec`.

## Compiled evidence

`node --test test/verified-change/source-identity-spec.test.ts` compiles the package with `tsconfig.build.json` into a
temporary folder and imports `source/identity.js` from it, as a consumer of the artifact does, then reports:

```text
✔ the compiled package resolves every identity kind at its expected span
✔ the compiled package keeps every identity when the host moves or its display name changes
✔ the compiled package reports a colliding namespace and an ambiguous path at their spans
```

The rejection it observes, quoted from `expected-collision.json` and `expected-ambiguous.json`:

```text
source.namespace-collision  docs/index.md:1:1  The file /host/a/docs/index.md sits in the namespace
                            "velella-sh-mizzen", which more than one repository claims, so it cannot be resolved.
source.ambiguous-path       docs/index.md:1:1  The path /host/shared/docs/index.md is claimed by
                            velella-sh-lateen/lateen@dddddddddddd and velella-sh-mizzen/mizzen@cccccccccccc;
                            name one repository.
```

The moved host resolves to the same seven identities and zero problems as `host.json`, so no diagnostic changes when
the checkout folder or display name changes. An absent or unexecuted case leaves the release scope entry unproven;
this note is the ledger evidence until the case is registered in `release/scope.json` with the release cut.

