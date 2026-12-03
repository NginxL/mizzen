/**
 * Parse and canonicalize a Verified Change Envelope (#1586).
 *
 * The shape is checked against `../../schema/change-envelope.schema.json` with ajv; ajv's findings
 * become a JSON Pointer, a stable code, and a sentence that says what to write instead. Cross-field
 * rules then run: the scope cannot be empty, every scope and file path is relative, defaulting to
 * the edit-transaction scope, snapshot ids must equal the hash of their files, evidence and
 * acceptance ids are unique, and an acceptance check may cite only evidence the envelope carries.
 *
 * The parser fills every derived id and sorts every list, so two producers that assemble the same
 * change in a different order give byte-identical canonical JSON. `canonicalChangeEnvelope` is the
 * text a producer writes and a consumer hashes; it is canonical JSON with one trailing LF.
 *
 * Parsing is local and synchronous: no network, no model, no clock, no file read beyond the schema.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { ErrorObject } from "ajv";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import type {
  ChangeEnvelope,
  ChangeEnvelopeAcceptance,
  ChangeEnvelopeEvidence,
  ChangeEnvelopeParseResult,
  ChangeEnvelopeProblem,
  ChangeEnvelopeSnapshot,
  ChangeEnvelopeSource,
  EditTransactionScope,
} from "../contracts/edit-transaction.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";

// ajv is CommonJS: its default export is the class at run time, but its types name it.
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const schema = JSON.parse(
  readFileSync(new URL("../../schema/change-envelope.schema.json", import.meta.url), "utf8"),
) as object;
const validateShape = new Ajv2020({ strict: true, allErrors: true }).compile(schema);

/** A snapshot as validation leaves it: the id may be absent. */
interface RawSnapshot {
  readonly id?: string;
  readonly files: Readonly<Record<string, string>>;
}

/** The scope as validation leaves it; every list is present. */
interface RawScope {
  readonly pages: readonly string[];
  readonly blocks: readonly string[];
  readonly symbols: readonly string[];
  readonly records: readonly string[];
  readonly files: readonly string[];
}

/** An envelope as validation leaves it: derived ids may be absent. */
interface RawEnvelope {
  readonly version: 1;
  readonly id?: string;
  readonly source: ChangeEnvelopeSource;
  readonly base: RawSnapshot;
  readonly target: RawSnapshot;
  readonly scope: RawScope;
  readonly evidence: readonly ChangeEnvelopeEvidence[];
  readonly acceptance: readonly ChangeEnvelopeAcceptance[];
}

/** Parses an already-decoded JSON value such as `JSON.parse(text)`. */
export function parseChangeEnvelope(value: unknown): ChangeEnvelopeParseResult {
  if (!validateShape(value)) {
    return { problems: problemsFromAjv(validateShape.errors ?? []) };
  }
  return normalize(value as RawEnvelope);
}

/** The document a producer writes: canonical JSON and one trailing LF. */
export function canonicalChangeEnvelope(envelope: ChangeEnvelope): string {
  return `${canonicalJson(envelope)}\n`;
}

/** Fills derived ids, checks the rules one field cannot express, and sorts every list. */
function normalize(raw: RawEnvelope): ChangeEnvelopeParseResult {
  const problems: ChangeEnvelopeProblem[] = [];
  const source = sourceOf(raw.source, problems);
  const base = snapshotOf(raw.base, "base", problems);
  const target = snapshotOf(raw.target, "target", problems);
  const scope = scopeOf(raw.scope, problems);
  const evidence = evidenceOf(raw.evidence, problems);
  const acceptance = evidence === undefined ? undefined : acceptanceOf(raw.acceptance, evidence, problems);

  if (source === undefined || base === undefined || target === undefined || scope === undefined || evidence === undefined || acceptance === undefined) {
    return { problems };
  }

  const content = {
    version: 1 as const,
    source,
    base,
    target,
    scope,
    evidence,
    acceptance,
  };
  const id = sha256(canonicalJson(content));
  if (raw.id !== undefined && raw.id !== id) {
    problems.push({
      path: "/id",
      code: "change-envelope.id",
      message: "`id` must be the SHA-256 of the canonical envelope without `id`; remove it and parse again.",
    });
  }
  if (problems.length > 0) return { problems };
  return { envelope: { ...content, id }, problems };
}

/** Trims the changed path and refuses one that escapes the repository. */
function sourceOf(raw: ChangeEnvelopeSource, problems: ChangeEnvelopeProblem[]): ChangeEnvelopeSource | undefined {
  const path = raw.path.trim();
  const id = raw.repository.id.trim();
  if (!isRelativePath(path)) {
    problems.push({
      path: "/source/path",
      code: "change-envelope.invalid-source",
      message: "`source.path` must be a relative file path with forward slashes and no `..` segment.",
    });
    return undefined;
  }
  if (id === "") {
    problems.push({
      path: "/source/repository/id",
      code: "change-envelope.invalid-source",
      message: "`source.repository.id` must not be empty.",
    });
    return undefined;
  }
  return {
    repository: {
      id,
      commit: raw.repository.commit,
      build: raw.repository.build,
    },
    path,
    ...(raw.span === undefined ? {} : { span: raw.span }),
  };
}

/** Sorts the file hashes, derives the snapshot id, and refuses a supplied id that differs. */
function snapshotOf(raw: RawSnapshot, name: "base" | "target", problems: ChangeEnvelopeProblem[]): ChangeEnvelopeSnapshot | undefined {
  const files: Record<string, string> = {};
  let valid = true;
  for (const file of Object.keys(raw.files).sort(byCode)) {
    if (!isRelativePath(file)) {
      problems.push({
        path: `/${name}/files/${escapePointer(file)}`,
        code: "change-envelope.invalid-snapshot",
        message: `\`${name}\` file paths must be relative with forward slashes and no \`..\` segment.`,
      });
      valid = false;
      continue;
    }
    files[file] = raw.files[file]!;
  }
  const id = sha256(canonicalJson({ files }));
  if (raw.id !== undefined && raw.id !== id) {
    problems.push({
      path: `/${name}/id`,
      code: "change-envelope.snapshot-id",
      message: `\`${name}.id\` must be ${id}, the SHA-256 of the sorted file hashes; remove it and parse again.`,
    });
    valid = false;
  }
  return valid ? { id, files } : undefined;
}

/** Sorts every scope list and refuses an empty entry, a duplicate, or an escaping file path. */
function scopeOf(raw: RawScope, problems: ChangeEnvelopeProblem[]): EditTransactionScope | undefined {
  const lists: Record<string, readonly string[]> = {};
  for (const kind of ["pages", "blocks", "symbols", "records", "files"] as const) {
    const seen = new Set<string>();
    const values: string[] = [];
    raw[kind].forEach((entry, index) => {
      const value = entry.trim();
      if (value === "" || (kind === "files" && !isRelativePath(value))) {
        problems.push({
          path: `/scope/${kind}/${index}`,
          code: "change-envelope.invalid-scope",
          message: `\`scope.${kind}\` needs a non-empty ${kind === "files" ? "relative file path with forward slashes and no `..` segment" : "value"}.`,
        });
      } else if (seen.has(value)) {
        problems.push({
          path: `/scope/${kind}/${index}`,
          code: "change-envelope.invalid-scope",
          message: `\`scope.${kind}\` names \`${value}\` twice; keep one copy.`,
        });
      } else {
        seen.add(value);
        values.push(value);
      }
    });
    lists[kind] = values.sort(byCode);
  }
  const scope = lists as unknown as EditTransactionScope;
  if (scope.pages.length + scope.blocks.length + scope.symbols.length + scope.records.length + scope.files.length === 0) {
    problems.push({
      path: "/scope",
      code: "change-envelope.invalid-scope",
      message: "`scope` needs at least one page, block, symbol, record, or file; a change that touches nothing cannot be verified.",
    });
    return undefined;
  }
  return scope;
}

/** Trims evidence ids, refuses a duplicate, and sorts by id. */
function evidenceOf(raw: readonly ChangeEnvelopeEvidence[], problems: ChangeEnvelopeProblem[]): readonly ChangeEnvelopeEvidence[] | undefined {
  const ids = new Set<string>();
  const evidence: ChangeEnvelopeEvidence[] = [];
  let valid = true;
  raw.forEach((entry, index) => {
    const id = entry.id.trim();
    const ref = entry.ref.trim();
    if (id === "" || ref === "") {
      problems.push({
        path: `/evidence/${index}/${id === "" ? "id" : "ref"}`,
        code: "change-envelope.invalid-evidence",
        message: `\`evidence.${id === "" ? "id" : "ref"}\` must not be empty.`,
      });
      valid = false;
    } else if (ids.has(id)) {
      problems.push({
        path: `/evidence/${index}/id`,
        code: "change-envelope.duplicate-id",
        message: `Evidence id \`${id}\` is used twice; keep one entry.`,
      });
      valid = false;
    } else {
      ids.add(id);
      evidence.push({ id, ref: entry.ref.trim(), snapshot: entry.snapshot });
    }
  });
  return valid ? evidence.sort((a, b) => byCode(a.id, b.id)) : undefined;
}

/** Sorts acceptance checks and refuses a duplicate id or a citation to evidence that is absent. */
function acceptanceOf(
  raw: readonly ChangeEnvelopeAcceptance[],
  evidence: readonly ChangeEnvelopeEvidence[],
  problems: ChangeEnvelopeProblem[],
): readonly ChangeEnvelopeAcceptance[] | undefined {
  const known = new Set(evidence.map((entry) => entry.id));
  const ids = new Set<string>();
  const acceptance: ChangeEnvelopeAcceptance[] = [];
  let valid = true;
  raw.forEach((entry, index) => {
    const id = entry.id.trim();
    const statement = entry.statement.trim();
    const check = entry.check.trim();
    if (id === "" || statement === "" || check === "") {
      const field = id === "" ? "id" : statement === "" ? "statement" : "check";
      problems.push({
        path: `/acceptance/${index}/${field}`,
        code: "change-envelope.invalid-acceptance",
        message: `\`acceptance.${field}\` must not be empty.`,
      });
      valid = false;
      return;
    }
    if (ids.has(id)) {
      problems.push({
        path: `/acceptance/${index}/id`,
        code: "change-envelope.duplicate-id",
        message: `Acceptance id \`${id}\` is used twice; keep one entry.`,
      });
      valid = false;
      return;
    }
    ids.add(id);
    const cited: string[] = [];
    for (const reference of entry.evidence ?? []) {
      const value = reference.trim();
      if (!known.has(value)) {
        problems.push({
          path: `/acceptance/${index}/evidence`,
          code: "change-envelope.evidence-unknown",
          message: `Acceptance \`${id}\` cites evidence \`${value}\`, which is not in \`evidence\`.`,
        });
        valid = false;
      } else {
        cited.push(value);
      }
    }
    acceptance.push({
      id,
      statement,
      check,
      ...(entry.evidence === undefined ? {} : { evidence: cited.sort(byCode) }),
    });
  });
  return valid ? acceptance.sort((a, b) => byCode(a.id, b.id)) : undefined;
}

/** Translates ajv findings into stable codes, pointers, and sentences to act on. */
function problemsFromAjv(errors: readonly ErrorObject[]): readonly ChangeEnvelopeProblem[] {
  return errors.map(problemFromAjv);
}

/** Translates one ajv finding. */
function problemFromAjv(error: ErrorObject): ChangeEnvelopeProblem {
  switch (error.keyword) {
    case "required": {
      const key = String(error.params.missingProperty ?? "");
      if (key === "base") {
        return {
          path: "/base",
          code: "change-envelope.missing-base",
          message: "A verified change needs a `base` snapshot; add the file hashes it started from.",
        };
      }
      if (key === "target") {
        return {
          path: "/target",
          code: "change-envelope.missing-target",
          message: "A verified change needs a `target` snapshot; add the file hashes it produces.",
        };
      }
      return {
        path: `/${escapePointer(key)}`,
        code: "change-envelope.missing",
        message: `Missing required field \`${key}\`.`,
      };
    }
    case "additionalProperties": {
      const key = String(error.params.additionalProperty ?? "");
      return {
        path: `${error.instancePath}/${escapePointer(key)}`,
        code: "change-envelope.unknown-key",
        message: `Unknown field \`${key}\`; remove it or use a field the schema names.`,
      };
    }
    case "type":
      return {
        path: error.instancePath,
        code: "change-envelope.type",
        message: `\`${error.instancePath || "the envelope"}\` has the wrong type; use ${JSON.stringify(error.params.type)}.`,
      };
    case "const":
      return {
        path: error.instancePath,
        code: "change-envelope.version",
        message: "Only change-envelope version 1 is supported; set `version` to 1.",
      };
    case "pattern": {
      const path = error.instancePath;
      if (path.startsWith("/scope/")) {
        return {
          path,
          code: "change-envelope.invalid-scope",
          message: `\`${path}\` must be a non-empty scope value; a file path is relative with forward slashes and no \`..\` segment.`,
        };
      }
      if (path.startsWith("/source/path") || path.startsWith("/source/span/file") || path === "/source/repository/id") {
        return {
          path,
          code: "change-envelope.invalid-source",
          message: `\`${path}\` must not be empty and a path must be relative with forward slashes and no \`..\` segment.`,
        };
      }
      if (path.startsWith("/evidence/")) {
        return { path, code: "change-envelope.invalid-evidence", message: `\`${path}\` must not be empty.` };
      }
      if (path.startsWith("/acceptance/")) {
        return { path, code: "change-envelope.invalid-acceptance", message: `\`${path}\` must not be empty.` };
      }
      return {
        path,
        code: "change-envelope.format",
        message: `\`${path}\` has the wrong format; use a lowercase SHA-256, a Git commit id, or a stable id.`,
      };
    }
    case "propertyNames": {
      const property = String(error.params.propertyName ?? "");
      const path = `${error.instancePath}/${escapePointer(property)}`;
      if (error.instancePath.startsWith("/base") || error.instancePath.startsWith("/target")) {
        return {
          path,
          code: "change-envelope.invalid-snapshot",
          message: "Snapshot file paths must be relative with forward slashes and no `..` segment.",
        };
      }
      return { path, code: "change-envelope.unknown-key", message: `Unknown field \`${property}\`.` };
    }
    case "minimum":
      return {
        path: error.instancePath,
        code: "change-envelope.range",
        message: `\`${error.instancePath}\` must be at least ${String(error.params.limit)}.`,
      };
    case "minLength":
    case "minItems":
    case "minProperties":
      return {
        path: error.instancePath,
        code: "change-envelope.empty",
        message: `\`${error.instancePath || "the envelope"}\` must not be empty.`,
      };
    default:
      return {
        path: error.instancePath,
        code: "change-envelope.invalid",
        message: `\`${error.instancePath || "the envelope"}\` is invalid: ${error.message ?? error.keyword}.`,
      };
  }
}

/** Sorts by code point so macOS, Linux, and Windows agree. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** True for a relative path with forward slashes and no segment that escapes its root. */
function isRelativePath(path: string): boolean {
  return path !== "" && !path.startsWith("/") && !path.startsWith("\\") && !/^[A-Za-z]:/.test(path) &&
    !path.includes("\\") && !path.split("/").includes("..");
}

/** Escapes one JSON Pointer segment. */
function escapePointer(value: string): string {
  return value.replace(/~/gu, "~0").replace(/\//gu, "~1");
}
