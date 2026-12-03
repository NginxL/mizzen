/**
 * The public deploy manifest (#1919): a versioned description of one built folder, safe for a host to consume without
 * the source. It names the base path, the whole-build hash, each published file's digest, the redirects, headers,
 * visibility, and environment. A deployment passes preflight only against a fingerprint of the folder the manifest
 * describes, so a manifest edited after the build, or one offered without a verification, never becomes deployable.
 */
import type {
  DeployEnvironment,
  DeployEvidence,
  DeployFile,
  DeployHeaderRule,
  DeployManifest,
  DeployManifestResult,
  DeployPreflight,
  DeployProblem,
  DeployRedirect,
  DeployVisibility,
} from "../contracts/output.ts";
import { buildHashOf, byCodePoint, isIdentityPath } from "./build-hash.ts";

/** The manifest format this module reads and writes. */
export const DEPLOY_MANIFEST_VERSION = 1;

/** Every value a manifest's `environment` may hold. */
const ENVIRONMENTS: readonly DeployEnvironment[] = ["production", "preview"];

/** Every value a manifest's `visibility` may hold. */
const VISIBILITIES: readonly DeployVisibility[] = ["public", "private", "preview"];

/** Every redirect status a host must support. */
const REDIRECT_STATUSES: readonly DeployRedirect["status"][] = [301, 302, 307, 308];

/** A header name is an HTTP token: no spaces, colons, or controls. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** A SHA-256 as the engine writes it. */
const SHA256 = /^[0-9a-f]{64}$/;

/** What {@link createDeployManifest} needs. */
export interface DeployManifestInput {
  /** The path the build publishes under, from `--base` or the config's `base`. */
  readonly basePath: string;
  /** The fingerprint of the built folder: `fingerprint(out)`. */
  readonly evidence: DeployEvidence;
  /** Whether this is the public build or a preview. */
  readonly environment: DeployEnvironment;
  /** Who may read the deployment. */
  readonly visibility: DeployVisibility;
  /** The commit the build came from, when it is known. */
  readonly commit?: string;
  /** Redirects to publish, in the host's order. */
  readonly redirects?: readonly DeployRedirect[];
  /** Header rules to publish, in the host's order. */
  readonly headers?: readonly DeployHeaderRule[];
}

/** Trims a base path to the form the manifest records, without deciding whether it is valid. */
function normalizeBase(basePath: string): string {
  if (basePath === "" || basePath === "/") return "";
  return basePath.replace(/\/+$/, "");
}

/**
 * Binds a verified folder fingerprint to the manifest a host receives. Files and header rules are sorted by path, so
 * two builds of the same content produce byte-identical JSON; redirects stay in the order the caller gave them.
 */
export function createDeployManifest(input: DeployManifestInput): DeployManifest {
  const files: DeployFile[] = Object.keys(input.evidence.files)
    .sort(byCodePoint)
    .map((path) => ({ path, sha256: input.evidence.files[path]! }));
  const headers = [...(input.headers ?? [])].sort((a, b) => byCodePoint(a.path, b.path));
  return {
    version: DEPLOY_MANIFEST_VERSION,
    basePath: normalizeBase(input.basePath),
    buildHash: input.evidence.hash,
    ...(input.commit === undefined ? {} : { commit: input.commit }),
    files,
    redirects: [...(input.redirects ?? [])],
    headers,
    visibility: input.visibility,
    environment: input.environment,
  };
}

/** Whether a value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a base path is a path a host may publish under. */
function validBase(basePath: string): boolean {
  if (basePath === "") return true;
  if (!basePath.startsWith("/") || basePath.startsWith("//") || basePath.endsWith("/")) return false;
  return basePath.split("/").every((segment) => segment !== "." && segment !== "..");
}

/** Reads the manifest's files, or every reason they are not a file list. */
function readFiles(value: unknown, problems: DeployProblem[]): readonly DeployFile[] {
  if (!Array.isArray(value)) {
    problems.push({ code: "deploy.manifest", message: "The manifest does not list its files." });
    return [];
  }
  const files: DeployFile[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (!isRecord(entry) || typeof entry.path !== "string" || typeof entry.sha256 !== "string") {
      problems.push({ code: "deploy.manifest", message: `File entry ${index} needs a path and a sha256.` });
      continue;
    }
    if (!isIdentityPath(entry.path)) {
      problems.push({ code: "deploy.file-path", message: `"${entry.path}" is not a path a deployment can name.`, path: entry.path });
    }
    if (!SHA256.test(entry.sha256)) {
      problems.push({ code: "deploy.file-digest", message: `"${entry.path}" does not carry a SHA-256 digest.`, path: entry.path });
    }
    if (seen.has(entry.path)) {
      problems.push({ code: "deploy.file-duplicate", message: `"${entry.path}" is listed twice.`, path: entry.path });
      continue;
    }
    seen.add(entry.path);
    files.push({ path: entry.path, sha256: entry.sha256 });
  }
  return files.sort((a, b) => byCodePoint(a.path, b.path));
}

/** Reads the manifest's redirects, or every reason they are not a redirect list. */
function readRedirects(value: unknown, problems: DeployProblem[]): readonly DeployRedirect[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    problems.push({ code: "deploy.manifest", message: "The manifest's redirects are not a list." });
    return [];
  }
  const redirects: DeployRedirect[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.from !== "string" ||
      typeof entry.to !== "string" ||
      !REDIRECT_STATUSES.includes(entry.status as DeployRedirect["status"])
    ) {
      problems.push({ code: "deploy.redirect", message: "A redirect needs from, to, and one of 301, 302, 307, or 308." });
      continue;
    }
    if (!entry.from.startsWith("/")) {
      problems.push({ code: "deploy.redirect", message: `Redirect "${entry.from}" is not a path.`, path: entry.from });
    }
    redirects.push({ from: entry.from, to: entry.to, status: entry.status as DeployRedirect["status"] });
  }
  return redirects;
}

/** Reads the manifest's header rules, or every reason they are not a header list. */
function readHeaders(value: unknown, problems: DeployProblem[]): readonly DeployHeaderRule[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    problems.push({ code: "deploy.manifest", message: "The manifest's headers are not a list." });
    return [];
  }
  const rules: DeployHeaderRule[] = [];
  for (const rule of value) {
    if (!isRecord(rule) || typeof rule.path !== "string" || !Array.isArray(rule.headers)) {
      problems.push({ code: "deploy.header", message: "A header rule needs a path and a list of headers." });
      continue;
    }
    const headers = [];
    for (const header of rule.headers) {
      if (
        !isRecord(header) ||
        typeof header.name !== "string" ||
        typeof header.value !== "string" ||
        !HEADER_NAME.test(header.name) ||
        /[\r\n]/.test(header.value)
      ) {
        problems.push({ code: "deploy.header", message: `Header rule "${rule.path}" has an invalid header.`, path: rule.path });
        continue;
      }
      headers.push({ name: header.name, value: header.value });
    }
    rules.push({ path: rule.path, headers });
  }
  return rules.sort((a, b) => byCodePoint(a.path, b.path));
}

/** Reads a deploy manifest from JSON, accepting only the version and fields this engine writes. */
export function parseDeployManifest(value: unknown): DeployManifestResult {
  const problems: DeployProblem[] = [];
  if (!isRecord(value)) {
    return { problems: [{ code: "deploy.manifest", message: "A deploy manifest is a JSON object." }] };
  }
  if (value.version !== DEPLOY_MANIFEST_VERSION) {
    problems.push({
      code: "deploy.version",
      message: `The manifest is version ${String(value.version)}; this engine reads version ${DEPLOY_MANIFEST_VERSION}.`,
    });
  }
  if (typeof value.basePath !== "string" || !validBase(value.basePath)) {
    problems.push({ code: "deploy.base-path", message: "The manifest's basePath is not a path a host can publish under." });
  }
  if (typeof value.buildHash !== "string" || !SHA256.test(value.buildHash)) {
    problems.push({ code: "deploy.build-hash", message: "The manifest does not carry a SHA-256 build hash." });
  }
  if (value.commit !== undefined && (typeof value.commit !== "string" || value.commit === "")) {
    problems.push({ code: "deploy.commit", message: "The manifest's commit is not a non-empty string." });
  }
  if (!ENVIRONMENTS.includes(value.environment as DeployEnvironment)) {
    problems.push({ code: "deploy.environment", message: "The manifest's environment is not production or preview." });
  }
  if (!VISIBILITIES.includes(value.visibility as DeployVisibility)) {
    problems.push({ code: "deploy.visibility", message: "The manifest's visibility is not public, private, or preview." });
  }
  const files = readFiles(value.files, problems);
  const redirects = readRedirects(value.redirects, problems);
  const headers = readHeaders(value.headers, problems);
  if (problems.length > 0) return { problems };
  return {
    manifest: {
      version: DEPLOY_MANIFEST_VERSION,
      basePath: value.basePath as string,
      buildHash: value.buildHash as string,
      ...(value.commit === undefined ? {} : { commit: value.commit as string }),
      files,
      redirects,
      headers,
      visibility: value.visibility as DeployVisibility,
      environment: value.environment as DeployEnvironment,
    },
    problems: [],
  };
}

/**
 * Checks a manifest against the fingerprint of the folder it claims to describe. A manifest without a fingerprint is
 * unverified and cannot pass, so a caller cannot skip the check by passing nothing. The file sets must match exactly:
 * a manifest that leaves out a published file, adds one, or changes one digest is a different build.
 */
export function preflightDeploy(manifest: unknown, evidence?: DeployEvidence): DeployPreflight {
  const parsed = parseDeployManifest(manifest);
  const problems: DeployProblem[] = [...parsed.problems];
  if (parsed.manifest === undefined) return { ok: false, problems };

  const value = parsed.manifest;
  if (evidence === undefined) {
    problems.push({
      code: "deploy.unverified",
      message: "The build has not been fingerprinted; deploy from a verified output folder.",
    });
    return { ok: false, problems };
  }
  if (!SHA256.test(evidence.hash)) {
    problems.push({ code: "deploy.evidence-hash", message: "The build evidence does not carry a SHA-256 hash." });
  } else if (buildHashOf(evidence.files) !== evidence.hash) {
    problems.push({ code: "deploy.evidence-hash", message: "The evidence's files do not produce its build hash." });
  }
  if (value.buildHash !== evidence.hash) {
    problems.push({ code: "deploy.build-hash", message: "The manifest's build hash is not the verified build's hash." });
  }
  if (value.environment === "preview" && value.visibility !== "preview") {
    problems.push({ code: "deploy.visibility", message: "A preview must be visible as a preview." });
  }
  if (value.environment === "production" && value.visibility === "preview") {
    problems.push({ code: "deploy.visibility", message: "A production deployment cannot carry preview visibility." });
  }

  const published = new Set(Object.keys(evidence.files));
  for (const file of value.files) {
    published.delete(file.path);
    const digest = evidence.files[file.path];
    if (digest === undefined) {
      problems.push({ code: "deploy.file-missing", message: `"${file.path}" is in the manifest but not in the build.`, path: file.path });
    } else if (digest !== file.sha256) {
      problems.push({ code: "deploy.file-digest", message: `"${file.path}" does not match the build's digest.`, path: file.path });
    }
  }
  for (const path of [...published].sort(byCodePoint)) {
    problems.push({ code: "deploy.file-extra", message: `"${path}" is in the build but not in the manifest.`, path });
  }
  return { ok: problems.length === 0, problems };
}
