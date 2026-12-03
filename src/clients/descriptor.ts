/**
 * Check a client's declared capabilities against the installed contract before it calls a tool.
 * Every unmet requirement is a located problem that names the fallback a client should take, so a
 * limited client gets an explicit supported path instead of a refusal after the call.
 */
import type { ClientCapabilities, ClientContractDescriptor, ClientProblem } from "../contracts/clients.ts";

/** The tools this client cannot call, with the capability it lacks and the fallback to use instead. */
export function checkClientRequirements(
  descriptor: ClientContractDescriptor,
  capabilities: ClientCapabilities,
): readonly ClientProblem[] {
  const fallbacks = new Map(descriptor.fallbacks.map((path) => [path.capability, path.fallback] as const));
  const problems: ClientProblem[] = [];
  for (const tool of descriptor.tools) {
    for (const need of tool.requires) {
      if (capabilities[need]) continue;
      problems.push({
        path: `/tools/${tool.name}`,
        code: "client.requirement-missing",
        message: `\`${tool.name}\` requires \`${need}\`, which this client does not declare; ${fallbacks.get(need) ?? "the tool is unavailable."}`,
      });
    }
  }
  return problems;
}
