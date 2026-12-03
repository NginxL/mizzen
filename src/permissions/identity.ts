/**
 * Agent identity and sessions.
 *
 * An identity is written once and then read everywhere: a session id is a hash of the identity, so two agents that
 * start with the same prompt still get two sessions, and every audit line can name the agent and its client. The
 * credential is a reference such as a key id, never the secret.
 */
import { createHash } from "node:crypto";
import type {
  AccessPolicy,
  AccessPolicyProblem,
  AgentIdentity,
  AgentIdentityParseResult,
  AgentSession,
} from "../contracts/permissions.ts";
import { policyLockOf } from "./lock.ts";

/** Parses an already-decoded identity: three non-empty, trimmed fields. */
export function parseAgentIdentity(value: unknown): AgentIdentityParseResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { problems: [problem("", "agent-identity.object", "An identity must be an object.")] };
  }
  const raw = value as Record<string, unknown>;
  const problems: AccessPolicyProblem[] = [];
  const fields: ("agent" | "client" | "credential")[] = ["agent", "client", "credential"];
  const trimmed: Record<string, string> = {};
  for (const field of fields) {
    const entry = raw[field];
    if (typeof entry !== "string" || entry.trim() === "") {
      problems.push(problem(`/${field}`, "agent-identity.missing", `An identity needs a non-empty \`${field}\`.`));
    } else {
      trimmed[field] = entry.trim();
    }
  }
  if (problems.length > 0) return { problems };
  const { agent, client, credential } = trimmed;
  if (agent === undefined || client === undefined || credential === undefined) {
    return { problems: [problem("", "agent-identity.missing", "An identity needs all three fields.")] };
  }
  return { identity: { agent, client, credential }, problems: [] };
}

/** A stable session id for one identity: same identity, same id; another identity never shares it. */
export function agentSessionId(identity: AgentIdentity): string {
  const text = `${identity.agent}\n${identity.client}\n${identity.credential}`;
  return `agent-${createHash("sha256").update(text).digest("hex")}`;
}

/** Starts a session for an identity. The prompt is recorded and never changes the id; a policy pins its lock. */
export function startAgentSession(identity: AgentIdentity, prompt: string, policy?: AccessPolicy): AgentSession {
  return {
    version: 1,
    id: agentSessionId(identity),
    identity,
    prompt,
    ...(policy === undefined ? {} : { policyLock: policyLockOf(policy) }),
  };
}

function problem(path: string, code: string, message: string): AccessPolicyProblem {
  return { path, code, message };
}
