/**
 * The portable knowledge bundle (#1594): a canonical writer and an offline verifier for one manifest and every file
 * it names. The manifest binds a stable source snapshot, a graph document, an evidence document, a visibility policy,
 * and any data or artifact files by path, byte length, and SHA-256. The graph and evidence keep their own versioned
 * contracts; this module only fixes where they live and what they hash to.
 *
 * Building is pure: every value is handed in, and the same input always gives the same manifest bytes and entry
 * hashes. Verifying never evaluates, imports, or parses entry content: it reads the manifest, checks the digest, the
 * shape, the policy, and every referenced hash. A bundle that fails any check is refused whole.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  KnowledgeBundleBuildResult,
  KnowledgeBundleEntry,
  KnowledgeBundleFileInput,
  KnowledgeBundleMediaType,
  KnowledgeBundlePolicy,
  KnowledgeBundleProblem,
  KnowledgeBundleReadResult,
  KnowledgeBundleReference,
  PortableKnowledgeBundle,
  RepositorySnapshot,
} from "../contracts/index.ts";
import { canonicalJson, sha256 } from "../data/lock.ts";

/** The manifest file a bundle writes at the bundle root. */
export const KNOWLEDGE_BUNDLE_FILE = "knowledge-bundle.json";

/** The graph document's path in every bundle. */
export const KNOWLEDGE_BUNDLE_GRAPH_FILE = "graph.json";

/** The evidence document's path in every bundle. */
export const KNOWLEDGE_BUNDLE_EVIDENCE_FILE = "evidence.json";

/** The bundle format this build writes and reads. */
export const KNOWLEDGE_BUNDLE_VERSION = 1;

/** The media types a bundle carries. The set holds no executable type, so no verifier has code to run. */
const MEDIA_TYPES: readonly KnowledgeBundleMediaType[] = [
  "application/json",
  "application/pdf",
  "image/png",
  "image/svg+xml",
  "text/html",
  "text/markdown",
  "text/plain",
];

/** A repository id or namespace: lowercase words joined by dashes. */
const NAME = /^[a-z][a-z0-9-]*$/;

/** A pinned commit: lowercase hexadecimal, at least seven characters. */
const COMMIT = /^[0-9a-f]{7,64}$/;

/** A lowercase SHA-256. */
const HASH = /^[a-f0-9]{64}$/;

/** True for a plain JSON object. */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True for a non-empty string after trimming. */
function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Compares strings by code point so every platform sorts alike. */
function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A relative path with forward slashes that stays inside the bundle root. */
function isBundlePath(path: string): boolean {
  return path !== "" && !path.startsWith("/") && !path.startsWith("\\") && !/^[A-Za-z]:/.test(path)
    && !path.includes("\\") && !path.split("/").includes("..");
}

/** True for one media type the bundle carries. */
function isMediaType(value: unknown): value is KnowledgeBundleMediaType {
  return MEDIA_TYPES.includes(value as KnowledgeBundleMediaType);
}

/** True for one entry visibility. */
function isVisibility(value: unknown): value is "public" | "restricted" {
  return value === "public" || value === "restricted";
}

/** The UTF-8 bytes of a string or a byte array. */
function bytesOf(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? new TextEncoder().encode(content) : content;
}

/** A problem at one JSON Pointer. */
function at(path: string, code: string, message: string): KnowledgeBundleProblem {
  return { path, code, message };
}

/** Escapes one JSON Pointer segment. */
function pointer(value: string): string {
  return value.replace(/~/gu, "~0").replace(/\//gu, "~1");
}

/** Validates the source snapshot and returns it trimmed, or records every problem. */
function sourceOf(value: unknown, problems: KnowledgeBundleProblem[]): RepositorySnapshot | undefined {
  if (!isObject(value)) {
    problems.push(at("/source", "knowledge-bundle.type", "`source` must be an object with an identity and a snapshot."));
    return undefined;
  }
  const repository = value.identity;
  if (!isObject(repository)) {
    problems.push(at("/source/identity", "knowledge-bundle.type", "`source.identity` must be an object with `id`, `commit`, and `build`."));
    return undefined;
  }
  let valid = true;
  if (!isText(repository.id) || !NAME.test(repository.id)) {
    problems.push(at("/source/identity/id", "knowledge-bundle.invalid-source", "`source.identity.id` must be lowercase words joined by dashes."));
    valid = false;
  }
  if (typeof repository.commit !== "string" || !COMMIT.test(repository.commit)) {
    problems.push(at("/source/identity/commit", "knowledge-bundle.invalid-source", "`source.identity.commit` must be 7 to 64 lowercase hexadecimal characters."));
    valid = false;
  }
  if (typeof repository.build !== "string" || !HASH.test(repository.build)) {
    problems.push(at("/source/identity/build", "knowledge-bundle.invalid-source", "`source.identity.build` must be a lowercase SHA-256."));
    valid = false;
  }
  if (!isText(value.snapshot)) {
    problems.push(at("/source/snapshot", "knowledge-bundle.invalid-source", "`source.snapshot` must be a non-empty snapshot id."));
    valid = false;
  }
  return valid
    ? {
        identity: { id: repository.id as string, commit: repository.commit as string, build: repository.build as string },
        snapshot: (value.snapshot as string).trim(),
      }
    : undefined;
}

/** Validates and sorts the visibility policy. */
function policyOf(value: unknown, problems: KnowledgeBundleProblem[]): KnowledgeBundlePolicy | undefined {
  if (!isObject(value)) {
    problems.push(at("/policy", "knowledge-bundle.type", "`policy` must be an object with `public` and `audiences`."));
    return undefined;
  }
  if (typeof value.public !== "boolean") {
    problems.push(at("/policy/public", "knowledge-bundle.invalid-policy", "`policy.public` must be true or false."));
    return undefined;
  }
  if (!Array.isArray(value.audiences)) {
    problems.push(at("/policy/audiences", "knowledge-bundle.invalid-policy", "`policy.audiences` must be a list."));
    return undefined;
  }
  const audiences: string[] = [];
  const seen = new Set<string>();
  let valid = true;
  value.audiences.forEach((entry, index) => {
    if (!isText(entry)) {
      problems.push(at(`/policy/audiences/${index}`, "knowledge-bundle.invalid-policy", "An audience must be a non-empty string."));
      valid = false;
    } else if (seen.has(entry)) {
      problems.push(at(`/policy/audiences/${index}`, "knowledge-bundle.invalid-policy", `The audience "${entry}" is listed twice; keep one copy.`));
      valid = false;
    } else {
      seen.add(entry);
      audiences.push(entry);
    }
  });
  if (value.public && audiences.length > 0) {
    problems.push(at("/policy/audiences", "knowledge-bundle.invalid-policy", "A public bundle cannot name audiences; remove them or set `policy.public` to false."));
    valid = false;
  }
  if (!value.public && audiences.length === 0) {
    problems.push(at("/policy/audiences", "knowledge-bundle.invalid-policy", "A bundle that is not public needs at least one audience."));
    valid = false;
  }
  return valid ? { public: value.public, audiences: audiences.sort(byCode) } : undefined;
}

/** One extra file after validation, with its exact bytes kept out of the problem list. */
interface PendingFile {
  readonly path: string;
  readonly mediaType: KnowledgeBundleMediaType;
  readonly visibility: "public" | "restricted";
  readonly bytes: Uint8Array;
}

/** Validates every extra file, refusing a duplicate or reserved path and a private entry in a public bundle. */
function filesOf(value: unknown, policy: KnowledgeBundlePolicy, problems: KnowledgeBundleProblem[]): readonly PendingFile[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    problems.push(at("/files", "knowledge-bundle.type", "`files` must be a list."));
    return undefined;
  }
  const files: PendingFile[] = [];
  const paths = new Set<string>();
  let valid = true;
  value.forEach((entry, index) => {
    const path = `/files/${index}`;
    if (!isObject(entry)) {
      problems.push(at(path, "knowledge-bundle.type", "A file must be an object with `path`, `mediaType`, `visibility`, and `content`."));
      valid = false;
      return;
    }
    if (typeof entry.path !== "string" || !isBundlePath(entry.path)) {
      problems.push(at(`${path}/path`, "knowledge-bundle.invalid-path", "A file path must be relative, use forward slashes, and have no `..` segment."));
      valid = false;
      return;
    }
    if (entry.path === KNOWLEDGE_BUNDLE_FILE || entry.path === KNOWLEDGE_BUNDLE_GRAPH_FILE || entry.path === KNOWLEDGE_BUNDLE_EVIDENCE_FILE) {
      problems.push(at(`${path}/path`, "knowledge-bundle.invalid-path", `\`${entry.path}\` is written by the bundle itself; choose another path.`));
      valid = false;
      return;
    }
    if (!isMediaType(entry.mediaType)) {
      problems.push(at(`${path}/mediaType`, "knowledge-bundle.invalid-media-type", `A media type must be one of ${MEDIA_TYPES.join(", ")}.`));
      valid = false;
    }
    if (!isVisibility(entry.visibility)) {
      problems.push(at(`${path}/visibility`, "knowledge-bundle.invalid-visibility", "A visibility must be `public` or `restricted`."));
      valid = false;
    } else if (policy.public && entry.visibility !== "public") {
      problems.push(at(`${path}/visibility`, "knowledge-bundle.invalid-policy", "A public bundle cannot carry a restricted entry; omit it instead."));
      valid = false;
    }
    if (typeof entry.content !== "string" && !(entry.content instanceof Uint8Array)) {
      problems.push(at(`${path}/content`, "knowledge-bundle.invalid-content", "A file's `content` must be a string or a byte array."));
      valid = false;
    }
    if (paths.has(entry.path)) {
      problems.push(at(`${path}/path`, "knowledge-bundle.duplicate-path", `\`${entry.path}\` is listed twice; keep one file.`));
      valid = false;
    } else {
      paths.add(entry.path);
    }
    if (valid) {
      files.push({
        path: entry.path,
        mediaType: entry.mediaType as KnowledgeBundleMediaType,
        visibility: entry.visibility as "public" | "restricted",
        bytes: bytesOf(entry.content as string | Uint8Array),
      });
    }
  });
  return valid ? files : undefined;
}

/** Validates the artifact paths and refuses a duplicate. */
function artifactPathsOf(value: unknown, problems: KnowledgeBundleProblem[]): readonly string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    problems.push(at("/artifacts", "knowledge-bundle.type", "`artifacts` must be a list of entry paths."));
    return undefined;
  }
  const paths: string[] = [];
  const seen = new Set<string>();
  let valid = true;
  value.forEach((entry, index) => {
    if (typeof entry !== "string" || !isBundlePath(entry)) {
      problems.push(at(`/artifacts/${index}`, "knowledge-bundle.invalid-path", "An artifact path must be relative, use forward slashes, and have no `..` segment."));
      valid = false;
    } else if (seen.has(entry)) {
      problems.push(at(`/artifacts/${index}`, "knowledge-bundle.duplicate-path", `\`${entry}\` is listed twice; keep one artifact.`));
      valid = false;
    } else {
      seen.add(entry);
      paths.push(entry);
    }
  });
  return valid ? paths.sort(byCode) : undefined;
}

/** One entry with the bytes that produced it. */
interface BuiltEntry {
  readonly entry: KnowledgeBundleEntry;
  readonly bytes: Uint8Array;
}

/** Builds one entry from bytes. */
function builtEntry(path: string, mediaType: KnowledgeBundleMediaType, visibility: "public" | "restricted", bytes: Uint8Array): BuiltEntry {
  return { entry: { path, mediaType, visibility, sha256: sha256(bytes), bytes: bytes.length }, bytes };
}

/** The manifest text a producer writes: canonical JSON and one trailing LF. */
export function knowledgeBundleText(bundle: PortableKnowledgeBundle): string {
  return `${canonicalJson(bundle)}\n`;
}

/** True for a JSON object a graph or evidence document may be. */
function isDocument(value: unknown): value is Record<string, unknown> {
  return isObject(value);
}

/**
 * Builds a bundle from untrusted input. Every list is sorted and every hash derived, so the same input gives
 * byte-identical files whatever order its arrays arrived in. Any problem returns neither a manifest nor files.
 */
export function buildPortableKnowledgeBundle(value: unknown): KnowledgeBundleBuildResult {
  if (!isObject(value)) {
    return { problems: [at("", "knowledge-bundle.type", "A bundle input must be a JSON object.")] };
  }
  const problems: KnowledgeBundleProblem[] = [];
  const source = sourceOf(value.source, problems);
  const policy = policyOf(value.policy, problems);
  if (!isDocument(value.graph)) {
    problems.push(at("/graph", "knowledge-bundle.type", "`graph` must be a JSON object defined by the graph contract."));
  }
  if (!isDocument(value.evidence)) {
    problems.push(at("/evidence", "knowledge-bundle.type", "`evidence` must be a JSON object defined by the evidence contract."));
  }
  const files = policy === undefined ? undefined : filesOf(value.files, policy, problems);
  const artifacts = artifactPathsOf(value.artifacts, problems);
  if (source === undefined || policy === undefined || files === undefined || artifacts === undefined
    || !isDocument(value.graph) || !isDocument(value.evidence)) {
    return { problems };
  }

  const inherited = policy.public ? "public" : "restricted";
  const graph = builtEntry(KNOWLEDGE_BUNDLE_GRAPH_FILE, "application/json", inherited, bytesOf(canonicalJson(value.graph)));
  const evidence = builtEntry(KNOWLEDGE_BUNDLE_EVIDENCE_FILE, "application/json", inherited, bytesOf(canonicalJson(value.evidence)));
  const entries = [graph, evidence, ...files.map((file) => builtEntry(file.path, file.mediaType, file.visibility, file.bytes))]
    .sort((a, b) => byCode(a.entry.path, b.entry.path));
  const byPath = new Map(entries.map((entry) => [entry.entry.path, entry.entry]));
  const references: KnowledgeBundleReference[] = [];
  artifacts.forEach((path, index) => {
    const entry = byPath.get(path);
    if (entry === undefined) {
      problems.push(at(`/artifacts/${index}`, "knowledge-bundle.invalid-ref", `\`${path}\` names no entry; add the file or remove the artifact.`));
      return;
    }
    references.push({ path: entry.path, sha256: entry.sha256 });
  });
  if (problems.length > 0) return { problems };

  const body: Omit<PortableKnowledgeBundle, "id"> = {
    version: KNOWLEDGE_BUNDLE_VERSION,
    source,
    policy,
    graph: { path: graph.entry.path, sha256: graph.entry.sha256 },
    evidence: { path: evidence.entry.path, sha256: evidence.entry.sha256 },
    artifacts: references,
    entries: entries.map((entry) => entry.entry),
  };
  const bundle: PortableKnowledgeBundle = { ...body, id: sha256(canonicalJson(body)) };
  const output = new Map<string, Uint8Array>();
  output.set(KNOWLEDGE_BUNDLE_FILE, bytesOf(knowledgeBundleText(bundle)));
  for (const entry of entries) output.set(entry.entry.path, entry.bytes);
  return { bundle, files: output, problems };
}

/** Writes a built bundle to `dir`, the manifest last, so a partial write never looks complete. */
export async function writePortableKnowledgeBundle(dir: string, value: unknown): Promise<KnowledgeBundleBuildResult> {
  const result = buildPortableKnowledgeBundle(value);
  if (result.bundle === undefined || result.files === undefined) return result;
  await mkdir(dir, { recursive: true });
  for (const [path, bytes] of result.files) {
    if (path === KNOWLEDGE_BUNDLE_FILE) continue;
    const target = join(dir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  await writeFile(join(dir, KNOWLEDGE_BUNDLE_FILE), result.files.get(KNOWLEDGE_BUNDLE_FILE)!);
  return result;
}

/** Checks one object's keys against a fixed set, so a later version's fields are refused rather than guessed. */
function onlyKeys(value: Record<string, unknown>, keys: readonly string[], path: string, problems: KnowledgeBundleProblem[]): void {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) {
      problems.push(at(`${path}/${pointer(key)}`, "knowledge-bundle.unknown-key", `Unknown field \`${key}\`; remove it or use a field version 1 names.`));
    }
  }
}

/** Reads one reference in a manifest and refuses a path or hash that cannot name an entry. */
function referenceOf(value: unknown, path: string, problems: KnowledgeBundleProblem[]): KnowledgeBundleReference | undefined {
  if (!isObject(value)) {
    problems.push(at(path, "knowledge-bundle.type", "A reference must be an object with `path` and `sha256`."));
    return undefined;
  }
  onlyKeys(value, ["path", "sha256"], path, problems);
  let valid = true;
  if (typeof value.path !== "string" || !isBundlePath(value.path)) {
    problems.push(at(`${path}/path`, "knowledge-bundle.invalid-path", "A reference path must be relative, use forward slashes, and have no `..` segment."));
    valid = false;
  }
  if (typeof value.sha256 !== "string" || !HASH.test(value.sha256)) {
    problems.push(at(`${path}/sha256`, "knowledge-bundle.invalid-entry", "A reference sha256 must be a lowercase SHA-256."));
    valid = false;
  }
  return valid ? { path: value.path as string, sha256: value.sha256 as string } : undefined;
}

/** Reads one entry in a manifest. */
function entryOf(value: unknown, path: string, problems: KnowledgeBundleProblem[]): KnowledgeBundleEntry | undefined {
  if (!isObject(value)) {
    problems.push(at(path, "knowledge-bundle.type", "An entry must be an object with `path`, `mediaType`, `visibility`, `sha256`, and `bytes`."));
    return undefined;
  }
  onlyKeys(value, ["path", "mediaType", "visibility", "sha256", "bytes"], path, problems);
  let valid = true;
  if (typeof value.path !== "string" || !isBundlePath(value.path)) {
    problems.push(at(`${path}/path`, "knowledge-bundle.invalid-path", "An entry path must be relative, use forward slashes, and have no `..` segment."));
    valid = false;
  }
  if (!isMediaType(value.mediaType)) {
    problems.push(at(`${path}/mediaType`, "knowledge-bundle.invalid-media-type", `A media type must be one of ${MEDIA_TYPES.join(", ")}.`));
    valid = false;
  }
  if (!isVisibility(value.visibility)) {
    problems.push(at(`${path}/visibility`, "knowledge-bundle.invalid-visibility", "A visibility must be `public` or `restricted`."));
    valid = false;
  }
  if (typeof value.sha256 !== "string" || !HASH.test(value.sha256)) {
    problems.push(at(`${path}/sha256`, "knowledge-bundle.invalid-entry", "An entry sha256 must be a lowercase SHA-256."));
    valid = false;
  }
  if (!Number.isSafeInteger(value.bytes) || (value.bytes as number) < 0) {
    problems.push(at(`${path}/bytes`, "knowledge-bundle.invalid-entry", "An entry's `bytes` must be a non-negative integer."));
    valid = false;
  }
  return valid
    ? {
        path: value.path as string,
        mediaType: value.mediaType as KnowledgeBundleMediaType,
        visibility: value.visibility as "public" | "restricted",
        sha256: value.sha256 as string,
        bytes: value.bytes as number,
      }
    : undefined;
}

/**
 * Reads a manifest without touching entry content: version, keys, shapes, reference resolution, policy, ordering,
 * and the bundle's own digest all have to pass, or no bundle is returned.
 */
export function readPortableKnowledgeBundle(value: unknown): KnowledgeBundleReadResult {
  if (!isObject(value)) return { problems: [at("", "knowledge-bundle.type", "A bundle must be a JSON object.")] };
  const problems: KnowledgeBundleProblem[] = [];
  onlyKeys(value, ["version", "id", "source", "policy", "graph", "evidence", "artifacts", "entries"], "", problems);
  if (value.version !== KNOWLEDGE_BUNDLE_VERSION) {
    problems.push(at("/version", "knowledge-bundle.version", "Only knowledge-bundle version 1 is supported; set `version` to 1."));
  }
  if (typeof value.id !== "string" || !HASH.test(value.id)) {
    problems.push(at("/id", "knowledge-bundle.invalid-entry", "The bundle id must be a lowercase SHA-256."));
  }
  const source = sourceOf(value.source, problems);
  const policy = policyOf(value.policy, problems);
  const graph = referenceOf(value.graph, "/graph", problems);
  const evidence = referenceOf(value.evidence, "/evidence", problems);
  if (graph !== undefined && graph.path !== KNOWLEDGE_BUNDLE_GRAPH_FILE) {
    problems.push(at("/graph/path", "knowledge-bundle.invalid-ref", `\`graph\` must name \`${KNOWLEDGE_BUNDLE_GRAPH_FILE}\`.`));
  }
  if (evidence !== undefined && evidence.path !== KNOWLEDGE_BUNDLE_EVIDENCE_FILE) {
    problems.push(at("/evidence/path", "knowledge-bundle.invalid-ref", `\`evidence\` must name \`${KNOWLEDGE_BUNDLE_EVIDENCE_FILE}\`.`));
  }

  const entries: KnowledgeBundleEntry[] = [];
  if (!Array.isArray(value.entries)) {
    problems.push(at("/entries", "knowledge-bundle.type", "`entries` must be a list."));
  } else {
    const seen = new Set<string>();
    value.entries.forEach((entry, index) => {
      const path = `/entries/${index}`;
      const parsed = entryOf(entry, path, problems);
      if (parsed === undefined) return;
      if (seen.has(parsed.path)) {
        problems.push(at(`${path}/path`, "knowledge-bundle.duplicate-path", `\`${parsed.path}\` is listed twice; keep one entry.`));
      } else {
        seen.add(parsed.path);
      }
      if (entries.length > 0 && byCode(entries[entries.length - 1]!.path, parsed.path) >= 0) {
        problems.push(at(`${path}/path`, "knowledge-bundle.unsorted", "`entries` must be sorted by path; sort them and build the id again."));
      }
      if (policy?.public === true && parsed.visibility !== "public") {
        problems.push(at(`${path}/visibility`, "knowledge-bundle.invalid-policy", "A public bundle cannot carry a restricted entry; omit it instead."));
      }
      entries.push(parsed);
    });
  }

  const artifacts: KnowledgeBundleReference[] = [];
  if (!Array.isArray(value.artifacts)) {
    problems.push(at("/artifacts", "knowledge-bundle.type", "`artifacts` must be a list."));
  } else {
    value.artifacts.forEach((artifact, index) => {
      const path = `/artifacts/${index}`;
      const parsed = referenceOf(artifact, path, problems);
      if (parsed === undefined) return;
      if (artifacts.length > 0 && byCode(artifacts[artifacts.length - 1]!.path, parsed.path) >= 0) {
        problems.push(at(`${path}/path`, "knowledge-bundle.unsorted", "`artifacts` must be sorted by path; sort them and build the id again."));
      }
      artifacts.push(parsed);
    });
  }

  if (source === undefined || policy === undefined || graph === undefined || evidence === undefined || !Array.isArray(value.entries) || !Array.isArray(value.artifacts)) {
    return { problems };
  }

  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  for (const [index, reference] of [graph, evidence, ...artifacts].entries()) {
    const entry = byPath.get(reference.path);
    const path = index === 0 ? "/graph" : index === 1 ? "/evidence" : `/artifacts/${index - 2}`;
    if (entry === undefined) {
      problems.push(at(path, "knowledge-bundle.invalid-ref", `\`${reference.path}\` names no entry; add the file or remove the reference.`));
    } else if (entry.sha256 !== reference.sha256) {
      problems.push(at(`${path}/sha256`, "knowledge-bundle.invalid-ref", `\`${reference.path}\` hashes to ${entry.sha256}, not ${reference.sha256}.`));
    }
  }
  if (problems.length > 0) return { problems };

  const bundle = value as unknown as PortableKnowledgeBundle;
  const { id: _id, ...body } = bundle;
  const id = sha256(canonicalJson(body));
  if (id !== bundle.id) {
    problems.push(at("/id", "knowledge-bundle.digest", `The bundle id is ${bundle.id}, but its body hashes to ${id}; build the bundle again.`));
  }
  return problems.length > 0 ? { problems } : { bundle, problems };
}

/**
 * Verifies a manifest and its files: every entry must be present, have the byte length it declares, and hash to the
 * SHA-256 it declares. Content is hashed as bytes and never parsed, imported, or executed.
 */
export function verifyPortableKnowledgeBundle(
  value: unknown,
  files: ReadonlyMap<string, string | Uint8Array>,
): KnowledgeBundleReadResult {
  const read = readPortableKnowledgeBundle(value);
  if (read.bundle === undefined) return read;
  const problems: KnowledgeBundleProblem[] = [];
  read.bundle.entries.forEach((entry, index) => {
    const content = files.get(entry.path);
    if (content === undefined) {
      problems.push(at(`/entries/${index}`, "knowledge-bundle.missing-content", `\`${entry.path}\` is named by the manifest but missing from the bundle.`));
      return;
    }
    const bytes = bytesOf(content);
    if (bytes.length !== entry.bytes) {
      problems.push(at(`/entries/${index}/bytes`, "knowledge-bundle.content-mismatch", `\`${entry.path}\` has ${bytes.length} bytes, not ${entry.bytes}; restore the original bytes.`));
      return;
    }
    const hash = sha256(bytes);
    if (hash !== entry.sha256) {
      problems.push(at(`/entries/${index}/sha256`, "knowledge-bundle.content-mismatch", `\`${entry.path}\` hashes to ${hash}, not ${entry.sha256}; restore the original bytes.`));
    }
  });
  return problems.length > 0 ? { problems } : { bundle: read.bundle, problems };
}