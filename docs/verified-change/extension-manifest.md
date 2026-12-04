# Local Extension Manifest

Status: version 1, specified for 0.3.0 (`030-extension-manifest`, #1543, #1618, #1623, #1626). This note fixes the
public contract; discovery and preflight compile into the package as `dist/plugins/extensions.js`.

A local extension declares, in one versioned manifest, the hooks it implements, the permissions it asks for, and the
SHA-256 of its entry file. A host discovers manifests under the paths it configured, checks the manifest and the
entry bytes, and refuses the extension before any of its code runs. There is no marketplace, no registry, no network,
and no implied trust: a manifest is data, and an entry file is read only to hash it.

## Terms

- **Manifest** is `mizzen.extension.json` inside one configured extension directory.
- **Capability** is one hook the extension implements, named like the plugin hook: `markdown`, `content`, `validate`,
  `model`, or `outputs`.
- **Permission** is one existing access capability: `read`, `write`, `execute`, `network`, or `publish`.
- **Grant** is what the host allows every discovered extension to request. A permission outside the grant is excess
  and refuses the extension.
- **Preflight** is discovery plus structural, path, permission, and integrity checks. It never imports, evaluates, or
  spawns the entry file.
- **Ready** means every check passed and nothing ran. **Refused** means at least one problem was reported, and the
  extension must not run.

## Version boundary

`EXTENSION_MANIFEST_VERSION` is `1`, exported from `@velella/mizzen/contracts` and written as `version` on every
manifest and result. Additive capabilities, permissions, or result fields keep version 1; a change to what a
capability grants, to an existing field's meaning, to a diagnostic code, or to the digest algorithm bumps it. A
manifest with another version is refused, not migrated.

The contract types live in `src/contracts/plugin.ts` and are type-only. Discovery and preflight live in
`src/plugins/extensions.ts`, so the package entry stays `version` only and no engine module becomes public by landing
beside it.

## Input

```ts
interface ExtensionManifest {
  readonly version: 1;
  readonly name: string;          // stable, non-empty
  readonly entry: string;         // relative to the extension directory
  readonly capabilities: readonly ExtensionCapability[];
  readonly permissions: readonly ExtensionPermission[];
  readonly integrity: { readonly algorithm: "sha256"; readonly digest: string };
}

interface ExtensionGrant {
  readonly version: 1;
  readonly permissions: readonly ExtensionPermission[];
}

interface ExtensionDiscoveryInput {
  readonly root: string;          // absolute site root
  readonly paths: readonly string[]; // site-relative extension directories
  readonly grant: ExtensionGrant;
}
```

`entry` must be a relative, `/`-separated path inside the extension directory. An absolute path, a backslash, a drive
letter, an empty, `.`, or `..` segment is refused with `extension.entry`; the file is not read. A configured path is
resolved under `root` and must stay there, or it is refused with `extension.path`.

The digest is lowercase hexadecimal SHA-256 of the entry file's bytes, computed after discovery. The entry may change
between discovery and execution; the host hashes the bytes it will run, so a mismatch is always refused.

## Output

```ts
interface ExtensionPreflight {
  readonly version: 1;
  readonly status: "ready" | "refused";
  readonly name: string;
  readonly path: string;          // manifest path relative to root
  readonly entry: string;
  readonly capabilities: readonly ExtensionCapability[];
  readonly permissions: readonly ExtensionPermission[];
  readonly integrity?: { readonly algorithm: "sha256"; readonly digest: string };
  readonly problems: readonly ExtensionProblem[];
}

interface ExtensionDiscovery {
  readonly version: 1;
  readonly status: "ready" | "refused";
  readonly extensions: readonly ExtensionPreflight[];
  readonly problems: readonly ExtensionProblem[];
}

interface ExtensionProblem {
  readonly path: string;          // JSON Pointer; "" is the document
  readonly code: string;          // stable, never reused for another meaning
  readonly message: string;
}
```

`discoverExtensions({ root, paths, grant })` returns one result. `status` is `ready` exactly when `problems` is empty
and every extension is `ready`. Capabilities and permissions are reported in contract order, not in the manifest's
array order, and extensions are sorted by name then manifest path, so two runs over the same input return the same
bytes regardless of the order the configured paths were listed in.

## Diagnostics

| Code | Reported at | When |
|---|---|---|
| `extension.invalid` | `""` | the manifest is not a JSON object, or cannot be parsed |
| `extension.unknown-key` | the unknown field's pointer | a field the contract does not name |
| `extension.version` | `/version` | the manifest is not version 1 |
| `extension.name` | `/name` | the name is not a non-empty string |
| `extension.entry` | `/entry` | the entry is absolute, uses `\`, or has an empty, `.`, or `..` segment |
| `extension.capabilities` | `/capabilities` | the list is not an array |
| `extension.permissions` | `/permissions` | the list is not an array |
| `extension.unsupported` | `/capabilities/<i>`, `/permissions/<i>` | a value is not a known capability or permission |
| `extension.duplicate` | `/capabilities/<i>`, `/permissions/<i>` | a capability or permission is listed twice |
| `extension.integrity` | `/integrity`, `/integrity/algorithm`, `/integrity/digest` | the algorithm is not `sha256` or the digest is not 64 lowercase hex |
| `extension.permission` | `/permissions/<i>` | a requested permission is outside the grant |
| `extension.integrity-mismatch` | `/integrity/digest` | the entry bytes do not hash to the declared digest |
| `extension.read` | `/entry` | the entry file is missing or cannot be read |
| `extension.path` | `""` | a configured path is absolute or leaves the root |
| `extension.missing` | `""` | a configured directory has no `mizzen.extension.json` |

Structural problems come first in document order, then entry read, permission, and integrity problems, so a fixture
reports the same order everywhere. A refused extension is still reported with its declared metadata, so a host can
show what it asked for; an unreadable manifest is reported only as a discovery-level problem.

## Fixtures

`test/fixtures/verified-change/extension-manifest/` holds one grant and five extension directories, and
`expected.json` names the exact result, including the configured paths it was discovered from:

| Extension | Expected |
|---|---|
| `extensions/valid` | `ready`, `sample-extension`, no problems. |
| `extensions/excess` | `refused`, `extension.permission` at `/permissions/1` because `execute` is outside the grant. |
| `extensions/mismatch` | `refused`, `extension.integrity-mismatch` at `/integrity/digest`. |
| `extensions/traversal` | `refused`, `extension.entry` at `/entry` because the entry leaves the directory. |
| `extensions/absolute` | `refused`, `extension.entry` at `/entry` because the entry is absolute. |
| `extensions/missing` | no manifest: `extension.missing` at `""`. |

The source contract is exercised by `test/extension-manifest.test.ts`. The installed case is
`acc-030-extension-manifest` in `test/verified-change/extension-manifest.test.ts`.

## Conformance

A producer conforms when an independent implementation writes the same manifest fields and the SHA-256 of the same
entry bytes. A consumer conforms when it discovers the checked-in fixture with the checked-in grant, loads
`sample-extension` as `ready`, and refuses excess permissions, a mismatched digest, a traversal entry, an absolute
entry, and a missing manifest with the codes above. Conformance is claimed only for the fields and cases the
fixtures exercise.

## Compiled evidence

`node --test test/verified-change/extension-manifest.test.ts` compiles the package with `tsconfig.build.json` into a
temporary folder and imports `plugins/extensions.js` from it, as a consumer of the artifact does, then reports:

```text
✔ the installed package discovers the valid fixture and reports it ready
✔ the installed package refuses excess permissions and a mismatched digest before execution
✔ the installed package refuses path traversal and absolute entries
✔ the installed package returns the same result for the configured paths in either order
```

The installed case id is `acc-030-extension-manifest`. An absent or unexecuted case leaves the release scope entry
unproven; this note is the ledger evidence until the case is registered in `release/scope.json` with the release cut.
