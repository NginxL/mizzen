/**
 * The policy lock and replay.
 *
 * A session records the policy version and digest it was opened under. A decision is made against that pinned policy:
 * the same lock and the same inputs replay to the same outcome, and a policy that no longer matches the lock is
 * refused instead of silently evaluated.
 */
import type {
  AccessDecision,
  AccessPolicy,
  AccessRequest,
  AgentSession,
} from "../contracts/permissions.ts";
import type { GatewayPolicyLock } from "../contracts/clients.ts";
import { decideAccess } from "./evaluate.ts";
import { accessPolicyFingerprint } from "./policy.ts";

/** The lock for one policy: its version and the SHA-256 of its normalized bytes. */
export function policyLockOf(policy: AccessPolicy): GatewayPolicyLock {
  return { version: policy.version, hash: accessPolicyFingerprint(policy) };
}

/** True when the policy still has the version and digest the lock names. */
export function policyLockMatches(policy: AccessPolicy, lock: GatewayPolicyLock): boolean {
  return lock.version === policy.version && lock.hash === accessPolicyFingerprint(policy);
}

/** Decides under a pinned policy; a lock that no longer matches is refused before any rule runs. */
export function decideLocked(
  policy: AccessPolicy,
  lock: GatewayPolicyLock,
  request: AccessRequest,
): AccessDecision {
  if (!policyLockMatches(policy, lock)) {
    return {
      allowed: false,
      capability: request.capability,
      rule: "policy.lock",
      reason: "The session is locked to another policy; reload the pinned policy or start a new session.",
    };
  }
  return decideAccess(policy, request);
}

/** True when a session is pinned to this exact policy. */
export function sessionMatchesPolicy(session: AgentSession, policy: AccessPolicy): boolean {
  return session.policyLock !== undefined && policyLockMatches(policy, session.policyLock);
}
