/**
 * Explicit degradation for clients that declare less. Every missing capability names what the
 * server does instead and why, so a limited client sees an honest fallback rather than a silent
 * change in behavior.
 */
import type { ClientCapabilities, ClientFallback, ClientFallbackPath, ClientProfile } from "../contracts/clients.ts";

/** Every capability and what the server does when it is unavailable, in report order. */
export const CLIENT_FALLBACK_PATHS: readonly ClientFallbackPath[] = [
  { capability: "tools", fallback: "No fallback; a client without tools cannot use the server." },
  { capability: "resources", fallback: "Read page Markdown through get_page; resources are not advertised." },
  { capability: "notifications", fallback: "Every answer is returned inline; no unsolicited notifications are sent." },
  { capability: "progress", fallback: "No progress notifications; repeat the read, or read the receipt's hash, to poll." },
  {
    capability: "longRunningTasks",
    fallback: "Calls run synchronously and return their receipt in the answer; there is no task id to poll.",
  },
  {
    capability: "approvals",
    fallback: "A write needs --allow-edits and any approval the access policy names; otherwise use propose_edit.",
  },
  {
    capability: "editing",
    fallback: "apply_edit is refused; propose_edit returns the span patch and diff to hand to a person.",
  },
  { capability: "cursors", fallback: "Lists return nextOffset for the next page instead of nextCursor." },
  {
    capability: "streaming",
    fallback: "Answers are returned whole when the call finishes; read a long operation through get_operation and its receipt hash.",
  },
  {
    capability: "crossRepository",
    fallback: "The served site is the only repository in one call; prepare one task per repository and name each site explicitly.",
  },
];

/** The reason each missing capability is reported with, in the same order. */
const REASONS: Readonly<Record<keyof ClientCapabilities, string>> = {
  tools: "No tools means no shared behavior.",
  resources: "The client did not declare MCP resource support.",
  notifications: "The client did not declare that it accepts notifications.",
  progress: "The client did not declare progress support.",
  longRunningTasks: "The client did not declare task creation for tool calls.",
  approvals: "The client did not declare that a person can approve an action.",
  editing: "The client declared that it cannot apply an edit safely.",
  cursors: "The client did not declare cursor support.",
  streaming: "The client did not declare streamed answers.",
  crossRepository: "The client did not declare multi-repository support.",
};

/** The name a fallback report uses; `longRunningTasks` is hyphenated there. */
function capabilityName(capability: keyof ClientCapabilities): string {
  if (capability === "longRunningTasks") return "long-running-tasks";
  if (capability === "crossRepository") return "cross-repository";
  return capability;
}

/** Every unavailable capability and its fallback, in report order. */
export function fallbacksOf(capabilities: ClientCapabilities): readonly ClientFallback[] {
  return CLIENT_FALLBACK_PATHS.filter((path) => path.capability !== "tools" && !capabilities[path.capability]).map((path) => ({
    capability: capabilityName(path.capability),
    fallback: path.fallback,
    reason: REASONS[path.capability],
  }));
}

/** The names a startup log spells out; every other capability is its own name. */
const LABELS: Readonly<Record<string, string>> = {
  "long-running-tasks": "long-running tasks",
  editing: "safe editing",
};

/** One line for a startup log: the client, its contract and protocol, and what was unavailable. */
export function clientReport(profile: ClientProfile): string {
  const unavailable = profile.fallbacks.length === 0 ? "all declared capabilities available" : `unavailable: ${profile.fallbacks.map((fallback) => LABELS[fallback.capability] ?? fallback.capability).join(", ")}`;
  return `client ${profile.client.id} (contract ${profile.contractVersion}, protocol ${profile.protocolVersion}); ${unavailable}`;
}
