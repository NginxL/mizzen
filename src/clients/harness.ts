/**
 * Run client-neutral compatibility harnesses through one adapter boundary. The core knows only an
 * id, the capabilities a harness declares, and a run function; it never names a client. Every
 * harness keeps its own observed result, and a skipped harness is not counted as a pass.
 */
import type { ClientCapabilities } from "../contracts/clients.ts";

/** What one harness observed. */
export type HarnessOutcome = "pass" | "fail" | "skipped";

/** The result of one harness, kept apart from every other harness. */
export interface HarnessObservation {
  /** Stable lowercase harness id, such as `mcp` or `cli`. */
  readonly id: string;
  /** The capabilities this harness declared before it ran. */
  readonly capabilities: readonly (keyof ClientCapabilities)[];
  readonly outcome: HarnessOutcome;
  /** What was observed, or why the harness failed or was skipped; empty for a pass with nothing to say. */
  readonly detail: string;
}

/** What a harness run may say; a run that returns nothing is a pass. */
export interface HarnessRun {
  readonly skipped?: boolean;
  readonly detail?: string;
}

/** One adapter at the boundary; the core reads nothing else about the client. */
export interface ClientHarness {
  readonly id: string;
  readonly capabilities: readonly (keyof ClientCapabilities)[];
  readonly run: () => Promise<HarnessRun | void>;
}

/** Runs every harness in id order and records pass, fail, or skipped separately. */
export async function runHarnesses(harnesses: readonly ClientHarness[]): Promise<readonly HarnessObservation[]> {
  const sorted = [...harnesses].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const observations: HarnessObservation[] = [];
  for (const harness of sorted) {
    try {
      const result = await harness.run();
      const outcome: HarnessOutcome = result?.skipped === true ? "skipped" : "pass";
      observations.push({ id: harness.id, capabilities: [...harness.capabilities], outcome, detail: result?.detail ?? "" });
    } catch (error) {
      observations.push({
        id: harness.id,
        capabilities: [...harness.capabilities],
        outcome: "fail",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return observations;
}
