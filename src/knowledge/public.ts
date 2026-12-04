/**
 * The public form of a knowledge declaration. The status, its scope, and its review state are always published: a
 * reader must be able to see that something is unknown. The rationale and the citation value are private by default —
 * an author who wants them published says so — and a private value is replaced with a fixed placeholder, never
 * shortened, hashed, or quoted, so no part of it reaches any public output.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  KnowledgeBundleEntry,
  KnowledgeBundleProblem,
  KnowledgeCitation,
  KnowledgeDeclaration,
  KnowledgePublicDeclaration,
  KnowledgeReview,
  KnowledgeScope,
  KnowledgeSnapshotDiff,
  KnowledgeSnapshotEntryChange,
  KnowledgeSnapshotFieldChange,
  KnowledgeSnapshotReadResult,
  KnowledgeStatus,
  PortableKnowledgeBundle,
} from "../contracts/knowledge.ts";
import type { SourcePos } from "../contracts/source.ts";
import { CONSUMER_SDK_VERSION } from "../contracts/version.ts";
import { formatSpan } from "../source/spans.ts";
import {
  KNOWLEDGE_BUNDLE_FILE,
  readPortableKnowledgeBundle,
  verifyPortableKnowledgeBundle,
} from "./bundle.ts";

/** The placeholder a private rationale is replaced with. It names nothing about the value. */
export const REDACTED_RATIONALE = "[rationale withheld]";

/** The placeholder a private citation is replaced with. */
export const REDACTED_CITATION = "[citation withheld]";

/** The public form of one declaration: the status, scope, review, and only what the author allowed. */
export function publicDeclarationOf(
  declaration: KnowledgeDeclaration,
  review: KnowledgeReview,
): KnowledgePublicDeclaration {
  const citation = publicCitation(declaration.citation);
  const rationale = declaration.rationale === undefined
    ? undefined
    : declaration.public === true
      ? declaration.rationale
      : REDACTED_RATIONALE;
  return {
    status: declaration.status,
    scope: declaration.scope.map((item) => ({ kind: item.kind, value: item.value })),
    ...(rationale === undefined ? {} : { rationale }),
    ...(citation === undefined ? {} : { citation }),
    review: { required: review.required, reasons: review.reasons },
    span: formatSpan(declaration.span),
    ...(declaration.expires === undefined ? {} : { expires: declaration.expires }),
    redacted: declaration.public !== true && (declaration.rationale !== undefined || privateCitation(declaration.citation)),
  };
}

/** The published citation, or `undefined` when there is none or it is private. */
function publicCitation(citation: KnowledgeCitation | undefined): string | undefined {
  if (citation === undefined) return undefined;
  return citation.public === true ? citation.value : REDACTED_CITATION;
}

/** True when a citation exists but is kept private. */
function privateCitation(citation: KnowledgeCitation | undefined): boolean {
  return citation !== undefined && citation.public !== true;
}

/** One scope limit as public output shows it. */
function publicScope(scope: KnowledgeScope): KnowledgeScope {
  return { kind: scope.kind, value: scope.value };
}

/** The span of a declaration as public output carries it: forward slashes, relative to the repository root. */
export function publicSpan(span: SourcePos): string {
  return formatSpan(span);
}

/** A consumer SDK problem at one JSON Pointer. */
function at(path: string, code: string, message: string): KnowledgeBundleProblem {
  return { path, code, message };
}

/** Compares strings by code point so every platform sorts alike. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Reads one bundle directory's manifest without touching its entries. A missing manifest, an unreadable one, and a
 * non-JSON one get their own directory-level code; every other refusal keeps the bundle contract's code.
 */
export async function readKnowledgeSnapshot(dir: string): Promise<KnowledgeSnapshotReadResult> {
  let text: string;
  try {
    text = await readFile(join(dir, KNOWLEDGE_BUNDLE_FILE), "utf8");
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    return {
      version: CONSUMER_SDK_VERSION,
      problems: [at("", missing ? "consumer-sdk.missing" : "consumer-sdk.unreadable", missing
        ? `\`${KNOWLEDGE_BUNDLE_FILE}\` is absent from \`${dir}\`; this directory holds no bundle.`
        : `\`${KNOWLEDGE_BUNDLE_FILE}\` in \`${dir}\` cannot be read: ${error instanceof Error ? error.message : String(error)}`)],
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return {
      version: CONSUMER_SDK_VERSION,
      problems: [at("", "consumer-sdk.invalid-json", `\`${KNOWLEDGE_BUNDLE_FILE}\` is not valid JSON; restore the canonical manifest.`)],
    };
  }
  const read = readPortableKnowledgeBundle(value);
  return {
    version: CONSUMER_SDK_VERSION,
    ...(read.bundle === undefined ? {} : { bundle: read.bundle }),
    problems: read.problems,
  };
}

/**
 * Reads the manifest and every entry it names, then requires each byte length and SHA-256. Content is hashed as
 * bytes and never parsed or executed; a bundle that fails any check is refused whole.
 */
export async function verifyKnowledgeSnapshot(dir: string): Promise<KnowledgeSnapshotReadResult> {
  const read = await readKnowledgeSnapshot(dir);
  if (read.bundle === undefined) return read;
  const files = new Map<string, string | Uint8Array>();
  for (const entry of read.bundle.entries) {
    try {
      files.set(entry.path, await readFile(join(dir, entry.path)));
    } catch {
      // A missing entry stays absent from the map; the verifier reports it against the manifest.
    }
  }
  const verified = verifyPortableKnowledgeBundle(read.bundle, files);
  return {
    version: CONSUMER_SDK_VERSION,
    ...(verified.bundle === undefined ? {} : { bundle: verified.bundle }),
    problems: verified.problems,
  };
}

/** One scalar manifest field's value as a string, or `undefined` when it should not be compared. */
function fieldChanges(
  baseline: PortableKnowledgeBundle,
  current: PortableKnowledgeBundle,
): KnowledgeSnapshotFieldChange[] {
  const fields: KnowledgeSnapshotFieldChange[] = [];
  const add = (path: string, from: string, to: string): void => {
    if (from !== to) fields.push({ path, change: "changed", from, to });
  };
  add("source.identity.id", baseline.source.identity.id, current.source.identity.id);
  add("source.identity.commit", baseline.source.identity.commit, current.source.identity.commit);
  add("source.identity.build", baseline.source.identity.build, current.source.identity.build);
  add("source.snapshot", baseline.source.snapshot, current.source.snapshot);
  add("policy.public", String(baseline.policy.public), String(current.policy.public));
  add("policy.audiences", baseline.policy.audiences.join(","), current.policy.audiences.join(","));
  add("graph.sha256", baseline.graph.sha256, current.graph.sha256);
  add("evidence.sha256", baseline.evidence.sha256, current.evidence.sha256);
  add(
    "artifacts",
    baseline.artifacts.map((entry) => entry.path).join(","),
    current.artifacts.map((entry) => entry.path).join(","),
  );
  return fields.sort((a, b) => byCode(a.path, b.path));
}

/** One entry's change, or `undefined` when both manifests carry the same entry. */
function entryChange(
  path: string,
  before: ReadonlyMap<string, KnowledgeBundleEntry>,
  after: ReadonlyMap<string, KnowledgeBundleEntry>,
): KnowledgeSnapshotEntryChange | undefined {
  const from = before.get(path);
  const to = after.get(path);
  if (from === undefined && to !== undefined) return { path, change: "added", to };
  if (from !== undefined && to === undefined) return { path, change: "removed", from };
  if (from === undefined || to === undefined) return undefined;
  const same = from.mediaType === to.mediaType && from.visibility === to.visibility
    && from.sha256 === to.sha256 && from.bytes === to.bytes;
  return same ? undefined : { path, change: "changed", from, to };
}

/**
 * Compares two already-verified bundle snapshots. Fields and entries keep a fixed order, so the same pair always gives
 * the same report; entry metadata is copied, but entry bytes never are.
 */
export function diffKnowledgeSnapshots(
  baseline: PortableKnowledgeBundle,
  current: PortableKnowledgeBundle,
): KnowledgeSnapshotDiff {
  const fields = fieldChanges(baseline, current);
  const before = new Map(baseline.entries.map((entry) => [entry.path, entry]));
  const after = new Map(current.entries.map((entry) => [entry.path, entry]));
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort(byCode);
  const entries: KnowledgeSnapshotEntryChange[] = [];
  for (const path of paths) {
    const change = entryChange(path, before, after);
    if (change !== undefined) entries.push(change);
  }
  return {
    version: CONSUMER_SDK_VERSION,
    baseline: baseline.source.snapshot,
    current: current.source.snapshot,
    identical: fields.length === 0 && entries.length === 0,
    fields,
    entries,
  };
}
