/**
 * The stable identity of one repository at one pinned build. The id is the only identity a change may name, so two
 * repositories that share a display name, a folder name, or a file name never merge.
 */
export interface RepositoryIdentity {
  /** Stable repository id, lowercase words joined by dashes. */
  readonly id: string;
  /** The pinned commit id. */
  readonly commit: string;
  /** The build hash of that commit. */
  readonly build: string;
}

/** One repository identity together with the snapshot the change set was planned against. */
export interface RepositorySnapshot {
  readonly identity: RepositoryIdentity;
  readonly snapshot: string;
}

/** True when two identities name the same repository at the same pinned commit and build. */
export function sameRepositoryIdentity(a: RepositoryIdentity, b: RepositoryIdentity): boolean {
  return a.id === b.id && a.commit === b.commit && a.build === b.build;
}

/**
 * A span in a source file, from its first character to its last. `file` is relative to the repository root,
 * using `/` on every platform; lines and columns are 1-based and the end is inclusive, so it names the last
 * character of the node. `endLine` is the same as `line` for a one-line node.
 */
export interface SourcePos {
  /** Path of the source file, relative to the repository root. */
  readonly file: string;
  /** Line where the node starts. */
  readonly line: number;
  /** Column where the node starts (inclusive). */
  readonly column: number;
  /** Line where the node ends (the same as `line` for a one-line node). */
  readonly endLine: number;
  /** Column of the node's last character (inclusive). */
  readonly endColumn: number;
}

/** The source identity format this build writes and reads. */
export type SourceIdentityFormat = 1;

/** The six kinds of stable source identity. */
export type SourceIdentityKind = "repository" | "commit" | "path" | "symbol" | "block" | "record";

/**
 * One repository on a host. `namespace`, `id`, and `commit` form its identity; `root` is where the checkout happens
 * to be and `display` is what a reader calls it, so moving or renaming it changes no identity.
 */
export interface SourceRepository {
  /** Lowercase words joined by dashes, such as `velella-sh-mizzen`; two repositories never share one. */
  readonly namespace: string;
  /** Lowercase words joined by dashes. */
  readonly id: string;
  /** The pinned commit: 7 to 64 lowercase hexadecimal characters. */
  readonly commit: string;
  /** The checkout's absolute folder on this host, using `/` on every platform. Never part of an identity. */
  readonly root: string;
  /** The readable name. Never part of an identity. */
  readonly display?: string;
  /** Where the declaration is written, for a positioned diagnostic. */
  readonly pos: SourcePos;
}

/** What one reference names within the repository its file belongs to. */
export interface SourceIdentityTarget {
  /** One of the six kinds; `path` when omitted. */
  readonly kind?: SourceIdentityKind;
  /** Repository-relative path; the reference's own file when omitted. */
  readonly path?: string;
  /** The exported symbol, for a `symbol` identity. */
  readonly symbol?: string;
  /** The first line and column of the block, for a `block` identity; a block is identified by its start. */
  readonly block?: { readonly line: number; readonly column: number };
  /** The record id, for a `record` identity. */
  readonly record?: string;
}

/** One reference written in a file, and where the file and the reference sit on the host. */
export interface SourceReferenceInput {
  /** The file's absolute path on the host, used only to find its repository. Never carried in an identity. */
  readonly file: string;
  /** Where the reference is written in that file, with `file` relative to the repository root. */
  readonly pos: SourcePos;
  readonly target?: SourceIdentityTarget;
}

/** Everything {@link resolveSourceIdentities} reads. Nothing here is reread from disk. */
export interface SourceIdentityInput {
  readonly repositories: readonly SourceRepository[];
  readonly references?: readonly SourceReferenceInput[];
}

/** One stable identity and where it was written. */
export interface SourceIdentity {
  /** The fully qualified id: `<namespace>/<repository>@<commit>` with the target appended by kind. */
  readonly id: string;
  readonly kind: SourceIdentityKind;
  readonly namespace: string;
  readonly repository: string;
  readonly commit: string;
  readonly path?: string;
  readonly symbol?: string;
  /** The block start as `line:column`. */
  readonly block?: string;
  readonly record?: string;
  /** Where the reference is written, never where the host keeps the file. */
  readonly pos: SourcePos;
}

/** A reference the resolver rejected, with the reason and the span to report it at. */
export type SourceIdentityProblemCode =
  | "source.invalid-repository"
  | "source.invalid-reference"
  | "source.namespace-collision"
  | "source.ambiguous-path"
  | "source.unknown-path";

export interface SourceIdentityProblem {
  readonly code: SourceIdentityProblemCode;
  readonly severity: "error";
  readonly message: string;
  readonly pos: SourcePos;
}

/** What a resolution returns: every identity in stable order and every rejection. */
export interface SourceIdentityReport {
  readonly format: SourceIdentityFormat;
  /** One per distinct id, sorted by id (code points). */
  readonly identities: readonly SourceIdentity[];
  /** Sorted by position, then code, then message. */
  readonly problems: readonly SourceIdentityProblem[];
}
