/**
 * The public compatibility matrix: one value, rendered twice. The JSON document is the source; the
 * Markdown table is generated from the same document in the same order, so the two formats cannot
 * disagree and a skipped harness is always visible.
 */
import type { ClientCapabilities } from "../contracts/clients.ts";
import type { HarnessObservation } from "./harness.ts";

/** What the matrix reports, before it is rendered. */
export interface CompatibilityReport {
  /** The installed Mizzen version. */
  readonly mizzen: string;
  /** The MCP protocol versions this build speaks, newest first. */
  readonly protocolVersions: readonly string[];
  /** The capabilities this build offers. */
  readonly capabilities: readonly (keyof ClientCapabilities)[];
  /** Every harness result, one per harness. */
  readonly harnesses: readonly HarnessObservation[];
}

/** Both public forms of the same matrix. */
export interface CompatibilityMatrix {
  /** The versioned JSON document, ending in one newline. */
  readonly json: string;
  /** The Markdown table, ending in one newline. */
  readonly markdown: string;
}

function cell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** Renders the matrix as versioned JSON and a Markdown table with the same outcomes in the same order. */
export function compatibilityMatrix(report: CompatibilityReport): CompatibilityMatrix {
  const harnesses = [...report.harnesses].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const summary = { pass: 0, fail: 0, skipped: 0 };
  for (const harness of harnesses) summary[harness.outcome] += 1;

  const document = {
    version: 1,
    mizzen: report.mizzen,
    protocolVersions: [...report.protocolVersions],
    capabilities: [...report.capabilities],
    summary,
    harnesses: harnesses.map((harness) => ({
      id: harness.id,
      capabilities: [...harness.capabilities],
      outcome: harness.outcome,
      detail: harness.detail,
    })),
  };

  const lines = [
    "# Client compatibility matrix",
    "",
    `Mizzen ${cell(document.mizzen)} · protocol ${document.protocolVersions.map(cell).join(", ")}`,
    "",
    "| Harness | Capabilities | Outcome | Detail |",
    "| --- | --- | --- | --- |",
    ...document.harnesses.map(
      (harness) =>
        `| ${cell(harness.id)} | ${harness.capabilities.map(cell).join(", ")} | ${harness.outcome} | ${cell(harness.detail) || "—"} |`,
    ),
    "",
    `${summary.pass} pass, ${summary.fail} fail, ${summary.skipped} skipped.`,
    "",
  ];

  return { json: `${JSON.stringify(document)}\n`, markdown: lines.join("\n") };
}
