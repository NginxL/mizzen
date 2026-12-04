/**
 * Discover local extension manifests (#1623) from the directories a host configured, and preflight each one before
 * any of its code runs.
 *
 * A manifest is data: this module reads `mizzen.extension.json`, validates its structure and paths, hashes the entry
 * file it names, and refuses the extension when a requested permission is outside the host's grant or the bytes do
 * not match the declared SHA-256. It never imports, evaluates, or spawns the entry file.
 *
 * The result is deterministic: configured paths are de-duplicated and sorted, capabilities and permissions are
 * reported in contract order, and extensions are sorted by name then path. No clock, network, or unordered map is
 * read.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { EXTENSION_MANIFEST_VERSION } from "../contracts/version.ts";
import type {
  ExtensionCapability,
  ExtensionDiscovery,
  ExtensionDiscoveryInput,
  ExtensionGrant,
  ExtensionIntegrity,
  ExtensionPermission,
  ExtensionPreflight,
  ExtensionProblem,
} from "../contracts/plugin.ts";

/** The fixed manifest file name inside one configured extension directory. */
export const EXTENSION_MANIFEST_FILE = "mizzen.extension.json";

const CAPABILITIES: readonly ExtensionCapability[] = ["markdown", "content", "validate", "model", "outputs"];
const PERMISSIONS: readonly ExtensionPermission[] = ["read", "write", "execute", "network", "publish"];
const MANIFEST_KEYS = ["capabilities", "entry", "integrity", "name", "permissions", "version"];
const INTEGRITY_KEYS = ["algorithm", "digest"];
const DIGEST = /^[0-9a-f]{64}$/u;

/** Code-point order, so the same names sort the same on every host. */
function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function problem(path: string, code: string, message: string): ExtensionProblem {
  return { path, code, message };
}

/** A JSON Pointer field name with `~` and `/` escaped. */
function pointerField(key: string): string {
  return key.replace(/~/gu, "~0").replace(/\//gu, "~1");
}

/** True for a relative, `/`-separated path with no empty, `.`, or `..` segment. */
function isInsidePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\") || /^[A-Za-z]:/u.test(path)) return false;
  return path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** The absolute path of a declared directory, or `undefined` when it is absolute or leaves the root. */
function underRoot(root: string, path: string): string | undefined {
  const abs = resolve(root, path);
  const rel = relative(root, abs);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? undefined : abs;
}

/** A known capability or permission in contract order, ignoring values the manifest already reported as unknown. */
function ordered<T extends string>(values: readonly unknown[], known: readonly T[]): readonly T[] {
  return known.filter((value) => values.includes(value));
}

/** True when every entry is a known value and no value repeats; the first defect is reported. */
function listProblem<T extends string>(
  values: readonly unknown[],
  known: readonly T[],
  at: string,
  label: string,
): ExtensionProblem | undefined {
  const seen = new Set<string>();
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (typeof value !== "string" || !(known as readonly string[]).includes(value)) {
      return problem(
        `${at}/${index}`,
        "extension.unsupported",
        `\`${label}[${index}]\` must be one of ${known.map((entry) => `"${entry}"`).join(", ")}.`,
      );
    }
    if (seen.has(value)) {
      return problem(`${at}/${index}`, "extension.duplicate", `\`${label}\` lists "${value}" twice; name it once.`);
    }
    seen.add(value);
  }
  return undefined;
}

/** Reads the entry bytes and checks the digest. A missing file and a mismatch are separate problems. */
async function checkIntegrity(
  directory: string,
  entry: string,
  integrity: ExtensionIntegrity | undefined,
  problems: ExtensionProblem[],
): Promise<void> {
  let bytes: Buffer;
  try {
    bytes = await readFile(resolve(directory, entry));
  } catch {
    problems.push(problem("/entry", "extension.read", `The entry file \`${entry}\` cannot be read.`));
    return;
  }
  if (integrity !== undefined) {
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== integrity.digest) {
      problems.push(
        problem("/integrity/digest", "extension.integrity-mismatch", "The entry file does not match the manifest's SHA-256 digest."),
      );
    }
  }
}

/** Preflights one decoded manifest. The returned result is never a throw, and nothing in it ran. */
async function preflight(
  value: unknown,
  manifestPath: string,
  directory: string,
  grant: ExtensionGrant,
): Promise<ExtensionPreflight> {
  const problems: ExtensionProblem[] = [];
  let name = manifestPath;
  let entry = "";
  let entrySafe = false;
  let capabilities: readonly ExtensionCapability[] = [];
  let permissions: readonly ExtensionPermission[] = [];

  if (!isPlainObject(value)) {
    return {
      version: 1,
      status: "refused",
      name,
      path: manifestPath,
      entry,
      capabilities,
      permissions,
      problems: [problem("", "extension.invalid", "A manifest must be a JSON object; write one object with `version`, `name`, `entry`, `capabilities`, `permissions`, and `integrity`.")],
    };
  }

  for (const key of Object.keys(value).sort(byCodePoint)) {
    if (!MANIFEST_KEYS.includes(key)) {
      problems.push(
        problem(`/${pointerField(key)}`, "extension.unknown-key", `Unknown field \`${key}\`; remove it or use a field the extension manifest names.`),
      );
    }
  }
  if (value.version !== EXTENSION_MANIFEST_VERSION) {
    problems.push(
      problem("/version", "extension.version", `Only extension manifest version ${EXTENSION_MANIFEST_VERSION} is supported; set \`version\` to ${EXTENSION_MANIFEST_VERSION}.`),
    );
  }
  if (typeof value.name !== "string" || value.name.trim() === "") {
    problems.push(problem("/name", "extension.name", "`name` must be a non-empty string."));
  } else {
    name = value.name;
  }
  if (typeof value.entry !== "string" || !isInsidePath(value.entry)) {
    if (typeof value.entry === "string") entry = value.entry;
    problems.push(
      problem(
        "/entry",
        "extension.entry",
        "`entry` must be a relative path inside the extension, with no `.` or `..` segment and no leading `/`.",
      ),
    );
  } else {
    entry = value.entry;
    entrySafe = true;
  }

  const declaredCapabilities: readonly unknown[] = Array.isArray(value.capabilities) ? value.capabilities : [];
  const capabilityProblem = Array.isArray(value.capabilities)
    ? listProblem(declaredCapabilities, CAPABILITIES, "/capabilities", "capabilities")
    : problem("/capabilities", "extension.capabilities", "`capabilities` must be a list.");
  if (capabilityProblem !== undefined) problems.push(capabilityProblem);
  capabilities = ordered(declaredCapabilities, CAPABILITIES);

  const declaredPermissions: readonly unknown[] = Array.isArray(value.permissions) ? value.permissions : [];
  const permissionProblem = Array.isArray(value.permissions)
    ? listProblem(declaredPermissions, PERMISSIONS, "/permissions", "permissions")
    : problem("/permissions", "extension.permissions", "`permissions` must be a list.");
  if (permissionProblem !== undefined) problems.push(permissionProblem);
  permissions = ordered(declaredPermissions, PERMISSIONS);

  let integrity: ExtensionIntegrity | undefined;
  if (!isPlainObject(value.integrity)) {
    problems.push(problem("/integrity", "extension.integrity", "`integrity` must be an object with `algorithm` and `digest`."));
  } else {
    for (const key of Object.keys(value.integrity).sort(byCodePoint)) {
      if (!INTEGRITY_KEYS.includes(key)) {
        problems.push(
          problem(`/integrity/${pointerField(key)}`, "extension.unknown-key", `Unknown field \`${key}\`; remove it or use a field the extension manifest names.`),
        );
      }
    }
    if (value.integrity.algorithm !== "sha256") {
      problems.push(problem("/integrity/algorithm", "extension.integrity", '`integrity.algorithm` must be "sha256".'));
    }
    if (typeof value.integrity.digest !== "string" || !DIGEST.test(value.integrity.digest)) {
      problems.push(problem("/integrity/digest", "extension.integrity", "`integrity.digest` must be 64 lowercase hexadecimal characters."));
    }
    if (value.integrity.algorithm === "sha256" && typeof value.integrity.digest === "string" && DIGEST.test(value.integrity.digest)) {
      integrity = { algorithm: "sha256", digest: value.integrity.digest };
    }
  }

  if (entrySafe) await checkIntegrity(directory, entry, integrity, problems);

  const granted = new Set(grant.permissions);
  for (let index = 0; index < declaredPermissions.length; index += 1) {
    const permission = declaredPermissions[index];
    if (typeof permission === "string" && (PERMISSIONS as readonly string[]).includes(permission) && !granted.has(permission as ExtensionPermission)) {
      problems.push(
        problem(
          `/permissions/${index}`,
          "extension.permission",
          `The extension requests \`${permission}\`, which the configured grant does not allow.`,
        ),
      );
    }
  }

  return {
    version: 1,
    status: problems.length === 0 ? "ready" : "refused",
    name,
    path: manifestPath,
    entry,
    capabilities,
    permissions,
    ...(integrity === undefined ? {} : { integrity }),
    problems,
  };
}

/** Reads one manifest file; `undefined` means the directory has none or it cannot be read. */
async function manifestText(directory: string): Promise<string | undefined> {
  try {
    return await readFile(resolve(directory, EXTENSION_MANIFEST_FILE), "utf8");
  } catch {
    return undefined;
  }
}

/** One refused result for a manifest file that is not readable JSON. */
function unreadable(manifestPath: string): ExtensionPreflight {
  return {
    version: 1,
    status: "refused",
    name: manifestPath,
    path: manifestPath,
    entry: "",
    capabilities: [],
    permissions: [],
    problems: [problem("", "extension.invalid", "The manifest file is not readable JSON; write one JSON object.")],
  };
}

/**
 * Discovers every configured extension directory, preflights each manifest, and returns the complete result. A
 * missing manifest and an unsafe configured path are discovery problems; everything else is located on its extension.
 */
export async function discoverExtensions(input: ExtensionDiscoveryInput): Promise<ExtensionDiscovery> {
  const root = resolve(input.root);
  const problems: ExtensionProblem[] = [];
  const extensions: ExtensionPreflight[] = [];
  const paths = [...new Set(input.paths)].sort(byCodePoint);

  for (const path of paths) {
    const directory = isInsidePath(path) ? underRoot(root, path) : undefined;
    if (directory === undefined) {
      problems.push(
        problem(
          "",
          "extension.path",
          `The configured extension path ${JSON.stringify(path)} must be a site-relative directory inside the root.`,
        ),
      );
      continue;
    }
    const manifestPath = `${path}/${EXTENSION_MANIFEST_FILE}`;
    const text = await manifestText(directory);
    if (text === undefined) {
      problems.push(
        problem("", "extension.missing", `The configured extension directory \`${path}\` has no ${EXTENSION_MANIFEST_FILE}.`),
      );
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      extensions.push(unreadable(manifestPath));
      continue;
    }
    extensions.push(await preflight(value, manifestPath, directory, input.grant));
  }

  extensions.sort((a, b) => byCodePoint(a.name, b.name) || byCodePoint(a.path, b.path));
  const ready = problems.length === 0 && extensions.every((entry) => entry.status === "ready");
  return { version: 1, status: ready ? "ready" : "refused", extensions, problems };
}
