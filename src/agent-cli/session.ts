/**
 * `agent session <file>`: read a gateway session document without MCP. The same parser the gateway
 * uses validates it, so a CLI-only client sees the same session and the same located problems.
 */
import { readFile } from "node:fs/promises";
import { parseGatewaySession } from "../mcp/gateway/session.ts";
import { emit, refuse, type AgentFormat, type AgentIo } from "./io.ts";

/** What `agent session` reads. */
export interface SessionOptions {
  readonly file: string;
  readonly format: AgentFormat;
}

/** Reads one gateway session, refuses a malformed document, and prints the normalized session. */
export async function sessionCommand(options: SessionOptions, io: AgentIo): Promise<number> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(options.file, "utf8"));
  } catch (error) {
    return refuse(io, options.format, "agent.session", [{
      path: "/file",
      code: "agent.session-unreadable",
      message: `${options.file} is not a readable JSON session: ${error instanceof Error ? error.message : String(error)}.`,
    }], 2);
  }
  const parsed = parseGatewaySession(value);
  if (parsed.session === undefined) return refuse(io, options.format, "agent.session", parsed.problems, 2);
  const session = parsed.session;
  return emit(io, options.format, { version: 1, ok: true, command: "agent.session", session }, `mizzen: session ${session.agent.id} on ${session.project.id} at ${session.snapshot.hash}.`);
}
