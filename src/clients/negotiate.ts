/**
 * Resolve one client against an installed descriptor before any tool runs. A client that declares
 * less gets the compatible path: every unavailable capability is `unavailable`, with its fallback
 * and reason, and never counts as a pass. A hello this build cannot serve is refused with located,
 * versioned problems and changes no state.
 */
import type {
  ClientCapabilities,
  ClientCapabilityStatus,
  ClientContractDescriptor,
  ClientHello,
  ClientNegotiation,
  ClientProblem,
} from "../contracts/clients.ts";
import { CLIENT_CONTRACT_VERSION } from "./version.ts";
import { detectClient } from "./detect.ts";
import { fallbacksOf } from "./fallback.ts";
import { CAPABILITY_KEYS } from "./registry.ts";

/** The hyphenated name a fallback report uses. */
function capabilityName(capability: keyof ClientCapabilities): string {
  if (capability === "longRunningTasks") return "long-running-tasks";
  if (capability === "crossRepository") return "cross-repository";
  return capability;
}

/** Problems that stop every call; the rest are reported fallbacks with a supported path. */
const BLOCKING = new Set(["client.version-newer", "client.version-invalid", "client.protocol-version-unsupported"]);

/** Builds one preflight result. Deterministic: the same descriptor and hello give the same report. */
export function negotiateClient(
  descriptor: ClientContractDescriptor,
  hello: ClientHello | undefined,
): ClientNegotiation {
  const profile = detectClient(hello, { protocolVersions: descriptor.protocolVersions });
  const fallbacks = fallbacksOf(profile.capabilities);
  const byName = new Map(fallbacks.map((fallback) => [fallback.capability, fallback] as const));
  const declared = new Map(descriptor.fallbacks.map((path) => [path.capability, path] as const));
  const problems: ClientProblem[] = profile.problems.filter((problem) => BLOCKING.has(problem.code));

  if (!profile.capabilities.tools) {
    problems.push({
      path: "/capabilities/tools",
      code: "client.tools-unavailable",
      message: "This client declares no tool support; the server has no shared behavior to offer.",
    });
  } else {
    for (const tool of descriptor.tools) {
      for (const need of tool.requires) {
        if (profile.capabilities[need] || declared.has(need)) continue;
        problems.push({
          path: `/tools/${tool.name}`,
          code: "client.requirement-unavailable",
          message: `\`${tool.name}\` requires \`${need}\`, which this client does not declare, and the contract names no fallback.`,
        });
      }
    }
  }

  const capabilities: ClientCapabilityStatus[] = CAPABILITY_KEYS.map((capability) => {
    if (profile.capabilities[capability]) return { capability, status: "available" };
    const fallback = byName.get(capabilityName(capability));
    const path = declared.get(capability);
    const text = fallback?.fallback ?? path?.fallback;
    return {
      capability,
      status: "unavailable",
      ...(text === undefined ? {} : { fallback: text }),
      ...(fallback === undefined ? {} : { reason: fallback.reason }),
    };
  });

  return {
    format: CLIENT_CONTRACT_VERSION,
    status: problems.length === 0 ? "ready" : "refused",
    client: profile.client,
    protocolVersion: profile.protocolVersion,
    capabilities,
    fallbacks,
    problems,
    migrated: profile.migrated,
  };
}
