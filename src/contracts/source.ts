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
