/**
 * A denial a caller can act on without learning what it could not see.
 *
 * The code is the decision rule, the policy is a fingerprint, the scope is the capability the caller needs, and the
 * action is derived from the rule alone. No path, resource id, collection, runner name, argument, or content value is
 * copied into the result.
 */
import type { AccessDenial, AccessDecision, AccessPolicy, AccessRequest } from "../contracts/permissions.ts";
import { accessPolicyFingerprint } from "./policy.ts";

/** The denial for a refused decision, or undefined when the decision allowed the request. */
export function denialOf(
  policy: AccessPolicy,
  request: AccessRequest,
  decision: AccessDecision,
): AccessDenial | undefined {
  if (decision.allowed) return undefined;
  return {
    capability: decision.capability,
    ...(request.operation === undefined ? {} : { operation: request.operation }),
    code: decision.rule,
    policy: accessPolicyFingerprint(policy),
    scope: decision.capability,
    action: nextAction(decision.rule),
  };
}

/** The safe next step for a stable rule code; it never names a denied resource. */
function nextAction(rule: string): string {
  if (rule.startsWith("capability.")) {
    const capability = rule.slice("capability.".length);
    return `Ask the task owner to grant the \`${capability}\` scope.`;
  }
  if (rule === "approval.stale") return "Request approval again against the current snapshot and policy.";
  if (rule === "approval.expired" || rule === "approval.revoked" || rule === "approval.time") {
    return "Request a new approval for the current time and snapshot.";
  }
  if (rule.startsWith("approval.")) return "Ask the delegator to approve this operation for the current snapshot.";
  if (rule.startsWith("read.")) return "Ask for access to the content this request needs.";
  if (rule.startsWith("write.")) return "Choose a path and scope inside the granted write policy.";
  if (rule.startsWith("execute.")) {
    return "Use a granted runner and only the inputs, resources, and arguments its grant names.";
  }
  if (rule.startsWith("network.")) return "Use an allowed destination in an allowed stage.";
  if (rule === "policy.lock") return "Start a session locked to this policy, or reload the pinned policy.";
  return "Ask the task owner for the access this request needs.";
}
