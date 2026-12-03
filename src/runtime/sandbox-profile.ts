/**
 * The sandbox profile parser: turn an untrusted value into one versioned execution profile, or name every missing or
 * incompatible field with a JSON Pointer and a stable code. Parsing is local, synchronous, and reads no clock, so an
 * invalid profile is refused before a workspace exists or a process starts.
 *
 * The decision helpers below are the policy half of the boundary: a path is allowed only when it is workspace-relative
 * and matched by the profile, and a network destination only when the exact host and port are named.
 */
import { createHash } from "node:crypto";
import type {
  AccessPolicyProblem,
  SandboxLimits,
  SandboxNetworkRule,
  SandboxProfile,
  SandboxProfileValidation,
} from "../contracts/permissions.ts";
import { SANDBOX_PROFILE_VERSION } from "../contracts/version.ts";
import { pathMatches, sitePathProblem } from "../permissions/match.ts";

const PROFILE_KEYS = ["env", "filesystem", "limits", "network", "version"] as const;
const FILESYSTEM_KEYS = ["read", "write"] as const;
const NETWORK_KEYS = ["allow"] as const;
const LIMIT_KEYS = ["cpuMs", "deadlineMs", "diskMb", "memoryMb", "outputBytes", "processes"] as const;
const RULE_KEYS = ["host", "port"] as const;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HOST = /^[A-Za-z0-9._:-]+$/;

/** Loader and runtime hooks that would let an allowlisted variable change what the child executes. */
const FORBIDDEN_ENV = new Set([
  "BASH_ENV",
  "DYLD_FRAMEWORK_PATH",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "ENV",
  "LD_LIBRARY_PATH",
  "LD_PRELOAD",
  "NODE_OPTIONS",
  "PYTHONPATH",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function problem(path: string, code: string, message: string): AccessPolicyProblem {
  return { path, code, message };
}

function dotted(path: string): string {
  return path.slice(1).replaceAll("/", ".");
}

function objectAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  code: string,
  help: string,
  problems: AccessPolicyProblem[],
): Record<string, unknown> | undefined {
  const raw = parent[key];
  if (raw === undefined) {
    problems.push(problem(path, code, `Missing required field \`${key}\`. ${help}`));
    return undefined;
  }
  if (!isRecord(raw)) {
    problems.push(problem(path, code, `\`${key}\` must be an object. ${help}`));
    return undefined;
  }
  return raw;
}

function unknownKeys(value: Record<string, unknown>, keys: readonly string[], path: string, problems: AccessPolicyProblem[]): void {
  for (const key of Object.keys(value).sort()) {
    if (!keys.includes(key)) {
      const at = path === "" ? `/${key}` : `${path}/${key}`;
      problems.push(problem(at, "sandbox.unknown-key", `Unknown field \`${key}\`. Use one of: ${keys.map((name) => `\`${name}\``).join(", ")}.`));
    }
  }
}

function stringsAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  code: string,
  problems: AccessPolicyProblem[],
  check?: (value: string, index: number, at: string) => void,
): readonly string[] | undefined {
  const raw = parent[key];
  if (raw === undefined) {
    problems.push(problem(path, code, `Missing required field \`${key}\`.`));
    return undefined;
  }
  if (!Array.isArray(raw)) {
    problems.push(problem(path, code, `\`${dotted(path)}\` must be an array of strings.`));
    return undefined;
  }
  const values: string[] = [];
  for (const [index, entry] of raw.entries()) {
    const at = `${path}/${index}`;
    if (typeof entry !== "string" || entry.trim() === "") {
      problems.push(problem(at, code, `\`${dotted(at)}\` must be a non-empty string.`));
      continue;
    }
    const text = entry.trim();
    if (values.includes(text)) {
      problems.push(problem(at, code, `\`${text}\` appears more than once; a list has unique entries.`));
      continue;
    }
    check?.(text, index, at);
    values.push(text);
  }
  return values;
}

function filesystemAt(raw: unknown, problems: AccessPolicyProblem[]): SandboxProfile["filesystem"] | undefined {
  if (!isRecord(raw)) {
    problems.push(problem("/filesystem", "sandbox.filesystem-missing", "`filesystem` must name the readable and writable path lists."));
    return undefined;
  }
  unknownKeys(raw, FILESYSTEM_KEYS, "/filesystem", problems);
  const validatePath = (value: string, _index: number, at: string): void => {
    const reason = sitePathProblem(value);
    if (reason !== undefined) {
      problems.push(problem(at, "sandbox.path-invalid", `\`${dotted(at)}\` must be workspace-relative: ${reason}.`));
    }
  };
  const read = stringsAt(raw, "read", "/filesystem/read", "sandbox.paths-invalid", problems, validatePath);
  const write = stringsAt(raw, "write", "/filesystem/write", "sandbox.paths-invalid", problems, validatePath);
  if (read === undefined || write === undefined) return undefined;
  return { read, write };
}

function networkAt(raw: unknown, problems: AccessPolicyProblem[]): SandboxProfile["network"] | undefined {
  if (!isRecord(raw)) {
    problems.push(problem("/network", "sandbox.network-missing", "`network` must name its `allow` list; an empty list keeps the run offline."));
    return undefined;
  }
  unknownKeys(raw, NETWORK_KEYS, "/network", problems);
  const rawAllow = raw.allow;
  if (rawAllow === undefined) {
    problems.push(problem("/network/allow", "sandbox.network-missing", "Missing required field `allow`. Use an empty list to keep the run offline."));
    return undefined;
  }
  if (!Array.isArray(rawAllow)) {
    problems.push(problem("/network/allow", "sandbox.network-invalid", "`network.allow` must be an array of `{ host, port }` rules."));
    return undefined;
  }
  const allow: SandboxNetworkRule[] = [];
  for (const [index, entry] of rawAllow.entries()) {
    const at = `/network/allow/${index}`;
    if (!isRecord(entry)) {
      problems.push(problem(at, "sandbox.network-invalid", `\`network.allow[${index}]\` must be an object with \`host\` and \`port\`.`));
      continue;
    }
    unknownKeys(entry, RULE_KEYS, at, problems);
    const host = entry.host;
    const port = entry.port;
    if (typeof host !== "string" || host.trim() === "" || !HOST.test(host.trim())) {
      problems.push(problem(`${at}/host`, "sandbox.network-invalid", `\`network.allow[${index}].host\` must be a host name or IP literal, without a scheme or port.`));
      continue;
    }
    if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) {
      problems.push(problem(`${at}/port`, "sandbox.network-invalid", `\`network.allow[${index}].port\` must be an integer from 1 to 65535.`));
      continue;
    }
    const normalized = host.trim().toLowerCase();
    if (allow.some((rule) => rule.host === normalized && rule.port === port)) {
      problems.push(problem(at, "sandbox.network-duplicate", `\`${normalized}:${port}\` appears more than once.`));
      continue;
    }
    allow.push({ host: normalized, port });
  }
  return { allow };
}

function envAt(raw: unknown, problems: AccessPolicyProblem[]): readonly string[] | undefined {
  if (raw === undefined) {
    problems.push(problem("/env", "sandbox.env-missing", "Missing required field `env`. Use an empty list to pass no extra variable."));
    return undefined;
  }
  if (!Array.isArray(raw)) {
    problems.push(problem("/env", "sandbox.env-invalid", "`env` must be an array of variable names."));
    return undefined;
  }
  const names: string[] = [];
  for (const [index, entry] of raw.entries()) {
    const at = `/env/${index}`;
    if (typeof entry !== "string" || !ENV_NAME.test(entry)) {
      problems.push(problem(at, "sandbox.env-invalid", `\`env[${index}]\` must be an environment variable name.`));
      continue;
    }
    if (FORBIDDEN_ENV.has(entry)) {
      problems.push(problem(at, "sandbox.env-forbidden", `\`${entry}\` could change what the child executes and is never passed through.`));
      continue;
    }
    if (names.includes(entry)) {
      problems.push(problem(at, "sandbox.env-duplicate", `\`${entry}\` appears more than once.`));
      continue;
    }
    names.push(entry);
  }
  return names;
}

function limitsAt(raw: unknown, problems: AccessPolicyProblem[]): SandboxLimits | undefined {
  if (!isRecord(raw)) {
    problems.push(problem("/limits", "sandbox.limits-missing", "`limits` must name every resource and time ceiling."));
    return undefined;
  }
  unknownKeys(raw, LIMIT_KEYS, "/limits", problems);
  const values: Partial<Record<(typeof LIMIT_KEYS)[number], number>> = {};
  for (const key of LIMIT_KEYS) {
    const value = raw[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      problems.push(problem(`/limits/${key}`, "sandbox.limit-invalid", `\`limits.${key}\` must be a positive integer.`));
    } else {
      values[key] = value;
    }
  }
  if (LIMIT_KEYS.some((key) => values[key] === undefined)) return undefined;
  return {
    cpuMs: values.cpuMs!,
    memoryMb: values.memoryMb!,
    diskMb: values.diskMb!,
    processes: values.processes!,
    deadlineMs: values.deadlineMs!,
    outputBytes: values.outputBytes!,
  };
}

/** Parses an execution profile from an already-decoded JSON value such as `JSON.parse(text)`. */
export function parseSandboxProfile(value: unknown): SandboxProfileValidation {
  if (!isRecord(value)) {
    return { problems: [problem("", "sandbox.not-object", "A sandbox profile must be a JSON object.")] };
  }
  const problems: AccessPolicyProblem[] = [];
  unknownKeys(value, PROFILE_KEYS, "", problems);

  const version = value.version;
  if (version === undefined) {
    problems.push(problem("/version", "sandbox.version-missing", `Missing required field \`version\`. Set it to ${SANDBOX_PROFILE_VERSION}.`));
  } else if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    problems.push(problem("/version", "sandbox.version-invalid", `\`version\` must be the integer ${SANDBOX_PROFILE_VERSION}.`));
  } else if (version > SANDBOX_PROFILE_VERSION) {
    problems.push(
      problem(
        "/version",
        "sandbox.version-newer",
        `Sandbox profile version ${version} is newer than the supported version ${SANDBOX_PROFILE_VERSION}; update the engine, or send version ${SANDBOX_PROFILE_VERSION}.`,
      ),
    );
  }

  const filesystem = filesystemAt(value.filesystem, problems);
  const network = networkAt(value.network, problems);
  const env = envAt(value.env, problems);
  const limits = limitsAt(value.limits, problems);

  if (problems.length > 0 || filesystem === undefined || network === undefined || env === undefined || limits === undefined) {
    return { problems };
  }
  return { profile: { version: SANDBOX_PROFILE_VERSION, filesystem, network, env, limits }, problems };
}

/** The canonical SHA-256 of a profile, independent of list order, so two equivalent profiles share one digest. */
export function sandboxProfileDigest(profile: SandboxProfile): string {
  const rules = profile.network.allow
    .map((rule) => ({ host: rule.host, port: rule.port }))
    .sort((a, b) => (a.host === b.host ? a.port - b.port : a.host < b.host ? -1 : 1));
  const canonical = {
    version: profile.version,
    filesystem: { read: [...profile.filesystem.read].sort(), write: [...profile.filesystem.write].sort() },
    network: { allow: rules },
    env: [...profile.env].sort(),
    limits: {
      cpuMs: profile.limits.cpuMs,
      memoryMb: profile.limits.memoryMb,
      diskMb: profile.limits.diskMb,
      processes: profile.limits.processes,
      deadlineMs: profile.limits.deadlineMs,
      outputBytes: profile.limits.outputBytes,
    },
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/** Why one workspace-relative path was allowed or refused. */
export interface SandboxPathDecision {
  readonly allowed: boolean;
  /** The rule that decided it, such as `filesystem.read` or `filesystem.escape`. */
  readonly rule: string;
  readonly reason: string;
}

/** Decides one workspace-relative read or write path against the profile's allowlist. */
export function decideSandboxPath(profile: SandboxProfile, kind: "read" | "write", path: string): SandboxPathDecision {
  const escape = sitePathProblem(path);
  if (escape !== undefined) {
    return { allowed: false, rule: "filesystem.escape", reason: `\`${path}\` is not workspace-relative: ${escape}.` };
  }
  const allowed = kind === "read" ? profile.filesystem.read : profile.filesystem.write;
  if (allowed.some((pattern) => pathMatches(pattern, path))) {
    return { allowed: true, rule: `filesystem.${kind}`, reason: `\`${path}\` matches the ${kind} allowlist.` };
  }
  return { allowed: false, rule: `filesystem.${kind}-denied`, reason: `\`${path}\` is outside the ${kind} allowlist.` };
}

/** Why one network destination was allowed or refused. */
export interface SandboxNetworkDecision {
  readonly allowed: boolean;
  readonly rule: string;
  readonly reason: string;
}

/** Decides one outbound destination; the default is closed and only an exact host and port opens it. */
export function sandboxNetworkDecision(profile: SandboxProfile, host: string, port: number): SandboxNetworkDecision {
  if (profile.network.allow.some((rule) => rule.host === host.trim().toLowerCase() && rule.port === port)) {
    return { allowed: true, rule: "network.allow", reason: `${host}:${port} is named by the profile.` };
  }
  return { allowed: false, rule: "network.default-deny", reason: `Network is closed to ${host}:${port}; name the host and port in the profile.` };
}
