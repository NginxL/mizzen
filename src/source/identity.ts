/**
 * Stable source identity: every reference resolves to one fully qualified id from the repository it was written in,
 * never from a display name or a folder a host happens to use. The resolver is pure: it reads its input and no disk,
 * clock, environment, or network, and two runs over the same input return the same report.
 */
import type {
  SourceIdentity,
  SourceIdentityFormat,
  SourceIdentityInput,
  SourceIdentityProblem,
  SourceIdentityProblemCode,
  SourceIdentityReport,
  SourceReferenceInput,
  SourceRepository,
  SourcePos,
} from "../contracts/source.ts";

/** The source identity format this build writes and reads. */
export const SOURCE_IDENTITY_VERSION: SourceIdentityFormat = 1;

/** A repository id or namespace: lowercase words joined by dashes, so it never contains the `/` of a qualified id. */
const SOURCE_NAME = /^[a-z][a-z0-9-]*$/;

/** A commit: lowercase hexadecimal, at least seven characters. */
const SOURCE_HASH = /^[0-9a-f]{7,64}$/;

/** An absolute host path, with `/` separators; a drive letter is accepted for the host it names. */
const SOURCE_HOST_PATH = /^(?:\/|[a-zA-Z]:\/)/;

/** Compares strings by code point, never by locale. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Compares two positions by file, then line, column, and end. */
function comparePos(a: SourcePos, b: SourcePos): number {
  return byCodePoint(a.file, b.file) || a.line - b.line || a.column - b.column || a.endLine - b.endLine || a.endColumn - b.endColumn;
}

/** True when a position names at least one character on one line. */
function validPos(pos: SourcePos | undefined): pos is SourcePos {
  if (pos === undefined || typeof pos.file !== "string" || pos.file === "") return false;
  const parts = [pos.line, pos.column, pos.endLine, pos.endColumn];
  if (!parts.every((value) => Number.isInteger(value) && value >= 1)) return false;
  return pos.endLine > pos.line || (pos.endLine === pos.line && pos.endColumn >= pos.column);
}

/** A repository-relative path that stays inside the repository: no absolute path, drive letter, or `..` segment. */
function relativePath(path: string): boolean {
  if (path === "" || SOURCE_HOST_PATH.test(path)) return false;
  return !path.replace(/\\/g, "/").split("/").some((segment) => segment === "..");
}

/** A host folder without trailing separators, so `under` and `depth` compare folder segments. */
function trimRoot(root: string): string {
  let end = root.length;
  while (end > 0 && root[end - 1] === "/") end -= 1;
  return root.slice(0, end);
}

/** True when `file` sits at `root` or below it. Both use `/`; `root` names a folder, not a string prefix. */
function under(file: string, root: string): boolean {
  const base = trimRoot(root);
  if (base === "") return file.startsWith("/");
  return file === base || file.startsWith(`${base}/`);
}

/** How many segments a root has, so a repository checked out inside another is the more specific match. */
function depth(root: string): number {
  return trimRoot(root).split("/").length;
}

/** A repository's `namespace/id@commit`, the prefix every other identity kind extends. */
function qualified(repo: SourceRepository): string {
  return `${repo.namespace}/${repo.id}@${repo.commit}`;
}

/**
 * The identity one reference names in `repo`, or the reason it names none. The position is always the reference's own
 * span, so every result can be reported at the place a reader wrote it.
 */
function identityOf(repo: SourceRepository, reference: SourceReferenceInput): SourceIdentity | string {
  const target = reference.target ?? {};
  const kind = target.kind ?? "path";
  const common = { namespace: repo.namespace, repository: repo.id, commit: repo.commit, pos: reference.pos };

  if (kind === "repository") return { id: `${repo.namespace}/${repo.id}`, kind, ...common };
  if (kind === "commit") return { id: qualified(repo), kind, ...common };
  if (kind !== "path" && kind !== "symbol" && kind !== "block" && kind !== "record") {
    return `The identity kind "${String(kind)}" is not one of repository, commit, path, symbol, block, or record.`;
  }

  const path = target.path ?? reference.pos.file;
  if (!relativePath(path)) return `The path "${path}" must be relative to the repository root and stay inside it.`;
  const pathId = `${qualified(repo)}:${path}`;

  if (kind === "path") return { id: pathId, kind, ...common, path };
  if (kind === "symbol") {
    if (typeof target.symbol !== "string" || target.symbol.trim() === "") return "A symbol identity needs `target.symbol`.";
    return { id: `${pathId}#${target.symbol}`, kind, ...common, path, symbol: target.symbol };
  }
  if (kind === "block") {
    const block = target.block;
    if (block === undefined || !Number.isInteger(block.line) || !Number.isInteger(block.column) || block.line < 1 || block.column < 1) {
      return "A block identity needs a 1-based `target.block.line` and `target.block.column`.";
    }
    const start = `${block.line}:${block.column}`;
    return { id: `${pathId}:${start}`, kind, ...common, path, block: start };
  }
  if (typeof target.record !== "string" || target.record.trim() === "") return "A record identity needs `target.record`.";
  return { id: `${pathId}!${target.record}`, kind, ...common, path, record: target.record };
}

/**
 * Resolves every reference against the host's repositories. A reference is resolved by the checkout folder it sits
 * under, never by its display name, so moving or renaming a host changes no id. The resolver fails closed: a
 * namespace more than one repository claims, a path more than one repository claims, and a file no repository
 * contains each produce an error at the reference's span instead of an identity. Identities are sorted by id and
 * problems by position, so two runs over the same input return the same report.
 */
export function resolveSourceIdentities(input: SourceIdentityInput): SourceIdentityReport {
  const problems: SourceIdentityProblem[] = [];
  const error = (code: SourceIdentityProblemCode, message: string, pos: SourcePos): void => {
    problems.push({ code, severity: "error", message, pos });
  };

  const usable: SourceRepository[] = [];
  for (const repo of input.repositories) {
    if (!SOURCE_NAME.test(repo.namespace)) {
      error("source.invalid-repository", `The namespace "${repo.namespace}" must be lowercase words joined by dashes.`, repo.pos);
    } else if (!SOURCE_NAME.test(repo.id)) {
      error("source.invalid-repository", `The repository id "${repo.id}" must be lowercase words joined by dashes.`, repo.pos);
    } else if (!SOURCE_HASH.test(repo.commit)) {
      error("source.invalid-repository", `The commit "${repo.commit}" must be 7 to 64 lowercase hexadecimal characters.`, repo.pos);
    } else if (!SOURCE_HOST_PATH.test(repo.root)) {
      error("source.invalid-repository", `The root "${repo.root}" must be an absolute host path using "/" separators.`, repo.pos);
    } else if (!validPos(repo.pos)) {
      error("source.invalid-repository", "A repository declaration needs a source position with a file and 1-based lines and columns.", repo.pos);
    } else {
      usable.push(repo);
    }
  }

  const firstByNamespace = new Map<string, SourceRepository>();
  const colliding = new Set<string>();
  for (const repo of [...usable].sort((a, b) => comparePos(a.pos, b.pos))) {
    const first = firstByNamespace.get(repo.namespace);
    if (first === undefined) {
      firstByNamespace.set(repo.namespace, repo);
    } else if (first.id !== repo.id || first.commit !== repo.commit) {
      colliding.add(repo.namespace);
      error(
        "source.namespace-collision",
        `The namespace "${repo.namespace}" is already used by ${qualified(first)}, so ${qualified(repo)} cannot claim it.`,
        repo.pos,
      );
    }
  }

  const identities = new Map<string, SourceIdentity>();
  for (const reference of [...(input.references ?? [])].sort((a, b) => comparePos(a.pos, b.pos))) {
    if (!validPos(reference.pos)) {
      error("source.invalid-reference", "A reference needs a source position with a file and 1-based lines and columns.", reference.pos);
      continue;
    }
    if (typeof reference.file !== "string" || !SOURCE_HOST_PATH.test(reference.file)) {
      error("source.invalid-reference", `The file "${String(reference.file)}" must be an absolute host path using "/" separators.`, reference.pos);
      continue;
    }

    const matched = usable.filter((repo) => under(reference.file, repo.root));
    const blocked = matched.filter((repo) => colliding.has(repo.namespace));
    if (blocked.length > 0) {
      error(
        "source.namespace-collision",
        `The file ${reference.file} sits in the namespace "${blocked[0]!.namespace}", which more than one repository claims, so it cannot be resolved.`,
        reference.pos,
      );
      continue;
    }
    if (matched.length === 0) {
      error("source.unknown-path", `No repository on the host contains ${reference.file}.`, reference.pos);
      continue;
    }

    const deepest = Math.max(...matched.map((repo) => depth(repo.root)));
    const closest = matched.filter((repo) => depth(repo.root) === deepest);
    const claimed = [...new Set(closest.map(qualified))].sort(byCodePoint);
    if (claimed.length > 1) {
      error("source.ambiguous-path", `The path ${reference.file} is claimed by ${claimed.join(" and ")}; name one repository.`, reference.pos);
      continue;
    }

    const identity = identityOf(closest[0]!, reference);
    if (typeof identity === "string") {
      error("source.invalid-reference", identity, reference.pos);
      continue;
    }
    if (!identities.has(identity.id)) identities.set(identity.id, identity);
  }

  return {
    format: SOURCE_IDENTITY_VERSION,
    identities: [...identities.values()].sort((a, b) => byCodePoint(a.id, b.id)),
    problems: problems.sort((a, b) => comparePos(a.pos, b.pos) || byCodePoint(a.code, b.code) || byCodePoint(a.message, b.message)),
  };
}
