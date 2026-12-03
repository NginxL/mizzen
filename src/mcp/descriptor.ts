/**
 * The installed contract a client reads at `initialize`: the versions it speaks, the transports it
 * offers, every public tool with the capability it needs and the input it validates, the answer
 * formats, and the fallback for each capability. It is built from the same registry and protocol
 * list the server serves, so it cannot drift from `tools/list`.
 */
import type { ClientCapabilities, ClientContractDescriptor, ClientReceiptFormat, ClientToolContract } from "../contracts/clients.ts";
import { CLIENT_FALLBACK_PATHS } from "../clients/fallback.ts";
import { CLIENT_CONTRACT_VERSION } from "../clients/version.ts";
import type { Tool } from "./tool.ts";

/** The two answer fields every tool writes, in the order a client reads them. */
export const RECEIPT_FORMATS: readonly ClientReceiptFormat[] = [
  {
    name: "text",
    mediaType: "text/plain",
    field: "content[0].text",
    use: "Every answer and refusal, including for a client that negotiated an older protocol.",
  },
  {
    name: "json",
    mediaType: "application/json",
    field: "structuredContent",
    use: "The same document as an object, when the client negotiated protocol 2025-06-18 or newer.",
  },
];

/** Capabilities a tool needs beyond `tools`, by tool name. */
const EXTRA_REQUIREMENTS: Readonly<Record<string, readonly (keyof ClientCapabilities)[]>> = {
  apply_edit: ["editing"],
};

/** Builds the descriptor from the served tools and protocol versions; the same input gives the same bytes. */
export function contractDescriptor(tools: readonly Tool[], protocolVersions: readonly string[]): ClientContractDescriptor {
  const contracts: ClientToolContract[] = [...tools]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((tool) => ({
      name: tool.name,
      requires: ["tools", ...(EXTRA_REQUIREMENTS[tool.name] ?? [])],
      inputSchema: tool.inputSchema as Readonly<Record<string, unknown>>,
    }));
  return {
    contractVersion: CLIENT_CONTRACT_VERSION,
    transports: ["stdio"],
    protocolVersions: [...protocolVersions],
    tools: contracts,
    receipts: RECEIPT_FORMATS,
    fallbacks: CLIENT_FALLBACK_PATHS,
  };
}
