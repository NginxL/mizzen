/**
 * The Portable Policy Decision (#1598, #1601): replay one fixed policy and snapshot and print one allow/deny per
 * request with the actor, the allowed resource, the policy fingerprint, and the approval reference. A denial carries
 * the machine-readable {@link AccessDenial} and no resource, so it never repeats a source, path, page, audience, or
 * value the caller may not see. The host authenticates; this module only reads the identity it was handed.
 *
 * The replay is pure and offline: it reads its input and no disk, clock, environment, network, or host adapter, and
 * two runs over the same input return byte-identical canonical text.
 */
import { POLICY_DECISION_VERSION } from "../contracts/version.ts";
import { canonicalJson } from "../data/canonical.ts";
import type {
  AccessPolicy,
  AccessRequest,
  PolicyDecisionInput,
  PolicyDecisionReport,
  PolicyDecisionReplayResult,
  PolicyDecisionResource,
  PortablePolicyDecision,
} from "../contracts/permissions.ts";
import { denialOf } from "./denial.ts";
import { decideAccess } from "./evaluate.ts";
import { byCodePoint, destinationOf } from "./match.ts";
import { accessPolicyFingerprint, parseAccessPolicy } from "./policy.ts";

/** Compares two decisions so a reversed request list gives the same report. */
function compareDecisions(a: PortablePolicyDecision, b: PortablePolicyDecision): number {
  return (
    byCodePoint(a.actor?.agent ?? "", b.actor?.agent ?? "") ||
    byCodePoint(a.capability, b.capability) ||
    byCodePoint(a.rule, b.rule) ||
    byCodePoint(canonicalJson(a), canonicalJson(b))
  );
}

/** The resource an allowed decision acted on; a denial never calls this. */
function resourceOf(request: AccessRequest): PolicyDecisionResource | undefined {
  switch (request.capability) {
    case "read":
      return request.resource === undefined
        ? undefined
        : { kind: request.resource.kind, id: request.resource.id };
    case "write":
      return request.path === undefined ? undefined : { kind: "path", id: request.path };
    case "execute":
      return request.runner === undefined ? undefined : { kind: "runner", id: request.runner };
    case "network":
      return request.destination === undefined
        ? undefined
        : { kind: "destination", id: destinationOf(request.destination) };
    default:
      return undefined;
  }
}

/**
 * Maps one engine decision into the portable shape. The resource is written only for an allowed request, so a denial
 * cannot leak the thing it refused; the denial carries a stable code and next action instead.
 */
export function portableDecisionOf(policy: AccessPolicy, request: AccessRequest): PortablePolicyDecision {
  const decision = decideAccess(policy, request);
  const resource = decision.allowed ? resourceOf(request) : undefined;
  const denial = denialOf(policy, request, decision);
  return {
    version: POLICY_DECISION_VERSION,
    decision: decision.allowed ? "allow" : "deny",
    capability: decision.capability,
    ...(request.operation === undefined ? {} : { operation: request.operation }),
    actor: request.actor ?? null,
    ...(request.delegator === undefined ? {} : { delegator: request.delegator }),
    ...(resource === undefined ? {} : { resource }),
    policy: accessPolicyFingerprint(policy),
    snapshot: request.snapshot,
    approval: decision.approval ?? null,
    rule: decision.rule,
    reason: decision.reason,
    ...(denial === undefined ? {} : { denial }),
  };
}

/** Parses the fixed policy, replays every request against one snapshot, and sorts the decisions. */
export function replayPolicyDecisions(input: PolicyDecisionInput): PolicyDecisionReplayResult {
  const snapshot = input.snapshot.trim();
  if (snapshot === "") {
    return {
      problems: [
        {
          path: "/snapshot",
          code: "policy-decision.invalid-replay",
          message: "A replay needs a non-empty snapshot id.",
        },
      ],
    };
  }
  const parsed = parseAccessPolicy(input.policy);
  const policy = parsed.policy;
  if (policy === undefined) return { problems: parsed.problems };

  const decisions = input.requests.map((request) =>
    portableDecisionOf(policy, { ...request, task: policy.task, snapshot }),
  );
  decisions.sort(compareDecisions);
  return {
    report: {
      version: POLICY_DECISION_VERSION,
      task: policy.task,
      snapshot,
      policy: accessPolicyFingerprint(policy),
      decisions,
    },
    problems: [],
  };
}

/** The text a producer writes and a consumer compares: canonical JSON with one trailing LF. */
export function canonicalPolicyDecisionReport(report: PolicyDecisionReport): string {
  return `${canonicalJson(report)}\n`;
}
