/**
 * The gateway session parser: turn an untrusted value into one pinned session, or name every missing or
 * incompatible field with a JSON Pointer and a stable code. Parsing is local, synchronous, and reads no clock:
 * the snapshot's `asOf` comes from the input, never from the current time. A newer contract version is refused
 * instead of guessed.
 */
import type { GatewaySession, GatewaySessionProblem, GatewaySessionValidation } from "../../contracts/clients.ts";
import { GATEWAY_SESSION_VERSION } from "../../contracts/version.ts";

const KEYS = ["agent", "capabilities", "client", "contractVersion", "policyLock", "project", "snapshot"] as const;

/** An ISO-8601 date, or an instant with a zone, such as `2026-01-15T09:30:00.000Z`. */
const AS_OF = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/;
const NO_SPACE = /^\S+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function problem(path: string, code: string, message: string): GatewaySessionProblem {
  return { path, code, message };
}

/** The dotted name a message prints for a JSON Pointer such as `/agent/id`. */
function dotted(path: string): string {
  return path.slice(1).replaceAll("/", ".");
}

function objectAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  code: string,
  help: string,
  problems: GatewaySessionProblem[],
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

function textAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  code: string,
  expect: string,
  problems: GatewaySessionProblem[],
  pattern?: RegExp,
): string | undefined {
  const raw = parent[key];
  if (typeof raw !== "string" || raw.trim() === "" || (pattern !== undefined && !pattern.test(raw.trim()))) {
    problems.push(problem(path, code, `\`${dotted(path)}\` must be ${expect}.`));
    return undefined;
  }
  return raw.trim();
}

function integerAt(
  parent: Record<string, unknown>,
  key: string,
  path: string,
  code: string,
  expect: string,
  problems: GatewaySessionProblem[],
): number | undefined {
  const raw = parent[key];
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    problems.push(problem(path, code, `\`${dotted(path)}\` must be ${expect}.`));
    return undefined;
  }
  return raw;
}

function capabilitiesOf(raw: unknown, problems: GatewaySessionProblem[]): readonly string[] | undefined {
  if (raw === undefined) {
    problems.push(
      problem("/capabilities", "gateway.capabilities-missing", "Missing required field `capabilities`. Name at least one capability both sides agreed on."),
    );
    return undefined;
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    problems.push(
      problem("/capabilities", "gateway.capabilities-invalid", "`capabilities` must be a non-empty array of capability names."),
    );
    return undefined;
  }
  const names: string[] = [];
  for (const [index, entry] of raw.entries()) {
    const path = `/capabilities/${index}`;
    if (typeof entry !== "string" || entry.trim() === "") {
      problems.push(problem(path, "gateway.capability-invalid", `\`capabilities[${index}]\` must be a non-empty capability name.`));
    } else if (names.includes(entry.trim())) {
      problems.push(problem(path, "gateway.capability-duplicate", `\`${entry.trim()}\` appears more than once; a capability set has unique names.`));
    } else {
      names.push(entry.trim());
    }
  }
  return names;
}

/** Parses a gateway session from an already-decoded JSON value such as `JSON.parse(text)`. */
export function parseGatewaySession(value: unknown): GatewaySessionValidation {
  if (!isRecord(value)) {
    return { problems: [problem("", "gateway.not-object", "A gateway session must be a JSON object.")] };
  }
  const problems: GatewaySessionProblem[] = [];

  for (const key of Object.keys(value).sort()) {
    if (!(KEYS as readonly string[]).includes(key)) {
      problems.push(
        problem(`/${key}`, "gateway.unknown-key", `Unknown field \`${key}\`. Use one of: ${KEYS.map((name) => `\`${name}\``).join(", ")}.`),
      );
    }
  }

  const version = value.contractVersion;
  if (version === undefined) {
    problems.push(
      problem("/contractVersion", "gateway.version-missing", `Missing required field \`contractVersion\`. Set it to ${GATEWAY_SESSION_VERSION}.`),
    );
  } else if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    problems.push(
      problem("/contractVersion", "gateway.version-invalid", `\`contractVersion\` must be the integer ${GATEWAY_SESSION_VERSION}, not ${JSON.stringify(version)}.`),
    );
  } else if (version > GATEWAY_SESSION_VERSION) {
    problems.push(
      problem(
        "/contractVersion",
        "gateway.version-newer",
        `Gateway session contract version ${version} is newer than the supported version ${GATEWAY_SESSION_VERSION}; update the server, or send version ${GATEWAY_SESSION_VERSION}.`,
      ),
    );
  }

  const agent = objectAt(value, "agent", "/agent", "gateway.agent-missing", "Give the authenticated agent's `id` and `name`.", problems);
  const agentId = agent === undefined ? undefined : textAt(agent, "id", "/agent/id", "gateway.agent-invalid", "a non-empty agent id", problems);
  const agentName = agent === undefined ? undefined : textAt(agent, "name", "/agent/name", "gateway.agent-invalid", "a non-empty agent name", problems);

  const client = objectAt(value, "client", "/client", "gateway.client-missing", "Give the client's `id` and `name`.", problems);
  const clientId = client === undefined ? undefined : textAt(client, "id", "/client/id", "gateway.client-invalid", "a non-empty client id", problems);
  const clientName = client === undefined ? undefined : textAt(client, "name", "/client/name", "gateway.client-invalid", "a non-empty client name", problems);

  const project = objectAt(value, "project", "/project", "gateway.project-missing", "Give the project's `id` and `root`.", problems);
  const projectId = project === undefined ? undefined : textAt(project, "id", "/project/id", "gateway.project-invalid", "a non-empty project id", problems);
  const projectRoot = project === undefined ? undefined : textAt(project, "root", "/project/root", "gateway.project-invalid", "a non-empty project root", problems);

  const snapshot = objectAt(value, "snapshot", "/snapshot", "gateway.snapshot-missing", "Give the pinned build `hash` and its `asOf` time.", problems);
  const snapshotHash = snapshot === undefined ? undefined : textAt(snapshot, "hash", "/snapshot/hash", "gateway.snapshot-invalid", "a build hash without whitespace", problems, NO_SPACE);
  const snapshotAsOf =
    snapshot === undefined
      ? undefined
      : textAt(snapshot, "asOf", "/snapshot/asOf", "gateway.snapshot-invalid", "an ISO-8601 date or instant, such as 2026-01-15T09:30:00.000Z", problems, AS_OF);

  const capabilities = capabilitiesOf(value.capabilities, problems);

  const lock = objectAt(value, "policyLock", "/policyLock", "gateway.policy-lock-missing", "Give the policy `version` and `hash` in force.", problems);
  const lockVersion = lock === undefined ? undefined : integerAt(lock, "version", "/policyLock/version", "gateway.policy-lock-invalid", "a positive integer", problems);
  const lockHash = lock === undefined ? undefined : textAt(lock, "hash", "/policyLock/hash", "gateway.policy-lock-invalid", "a policy hash without whitespace", problems, NO_SPACE);

  if (
    problems.length > 0 ||
    agentId === undefined ||
    agentName === undefined ||
    clientId === undefined ||
    clientName === undefined ||
    projectId === undefined ||
    projectRoot === undefined ||
    snapshotHash === undefined ||
    snapshotAsOf === undefined ||
    capabilities === undefined ||
    lockVersion === undefined ||
    lockHash === undefined
  ) {
    return { problems };
  }

  return {
    session: {
      contractVersion: GATEWAY_SESSION_VERSION,
      agent: { id: agentId, name: agentName },
      client: { id: clientId, name: clientName },
      project: { id: projectId, root: projectRoot },
      snapshot: { hash: snapshotHash, asOf: snapshotAsOf },
      capabilities,
      policyLock: { version: lockVersion, hash: lockHash },
    },
    problems,
  };
}
