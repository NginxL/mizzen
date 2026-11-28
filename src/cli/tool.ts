/**
 * `mizzen tool check <module> [--input <kind>=<file>]... [--data <dir>] [--root <dir>] [--network] [--timeout <ms>] [--format text|json]`
 *
 * Builds a tool module as the site build does, imports it in Node with no DOM, checks its exports, runs it once per
 * input with a timeout, and validates every result against the tool result schema. It exits 1 when anything fails and
 * opens no network connection unless the module needs one and `--network` is passed.
 *
 * Arguments are parsed here, not in `index.ts`.
 */
import { resolve } from "node:path";
import { checkTool, DEFAULT_TIMEOUT_MS, formatToolCheck } from "../tools/check.ts";
import type { CheckInput } from "../tools/check.ts";
import type { ToolInputKind } from "../contracts/tool.ts";

/** Where the command prints. */
export interface ToolIo {
  readonly log: (message: string) => void;
  readonly error: (message: string) => void;
}

export const toolUsage = `Usage: mizzen tool check <module> [--input <kind>=<file>]... [--data <dir>] [--root <dir>] [--network] [--timeout <ms>] [--format text|json]

  check  Build a tool module, import it in Node with no DOM, run it once per input, and validate each result

Options:
  --input <kind>=<file>  An input to run: file (the file's bytes), paste or url (the file's text); repeat for more.
                         With none, the module runs once with an empty input of its first kind.
  --data <dir>           The folder context.data(name) reads declared data files from
  --root <dir>           The site root whose node_modules packages resolve from (default: the current folder)
  --network              Allow a module that declares network use to call fetch
  --timeout <ms>         The time one run may take (default: ${DEFAULT_TIMEOUT_MS})
  --format <text|json>   How to print the report (default: text)
  -h, --help             Show this help
`;

function fail(message: string, error: (message: string) => void): number {
  error(`mizzen: ${message}`);
  error(toolUsage);
  return 2;
}

/** Runs the `tool` command. Returns the exit code: 0 passed, 1 failed, 2 for bad arguments. */
export async function runTool(args: readonly string[], io: ToolIo): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === undefined || sub === "-h" || sub === "--help") {
    io.log(toolUsage);
    return sub === undefined ? 2 : 0;
  }
  if (sub !== "check") return fail(`unknown tool command: ${sub}`, io.error);
  let module: string | undefined;
  let dataDir: string | undefined;
  let root = ".";
  let network = false;
  let timeoutMs: number | undefined;
  let format: "text" | "json" = "text";
  const inputs: CheckInput[] = [];
  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index]!;
    if (arg === "-h" || arg === "--help") {
      io.log(toolUsage);
      return 0;
    }
    if (arg === "--network") {
      network = true;
    } else if (arg === "--input" || arg === "--data" || arg === "--root" || arg === "--timeout" || arg === "--format") {
      const value = rest[++index];
      if (value === undefined || value === "") return fail(`${arg} needs a value`, io.error);
      if (arg === "--data") dataDir = resolve(value);
      else if (arg === "--root") root = value;
      else if (arg === "--timeout") {
        const ms = Number(value);
        if (!Number.isInteger(ms) || ms <= 0) return fail("--timeout needs a positive whole number of milliseconds", io.error);
        timeoutMs = ms;
      } else if (arg === "--format") {
        if (value !== "text" && value !== "json") return fail("--format must be text or json", io.error);
        format = value;
      } else {
        const eq = value.indexOf("=");
        const kind = value.slice(0, eq);
        if (eq < 1 || eq === value.length - 1 || (kind !== "file" && kind !== "paste" && kind !== "url")) return fail("--input needs <file|paste|url>=<file>", io.error);
        inputs.push({ kind: kind as ToolInputKind, file: resolve(value.slice(eq + 1)) });
      }
    } else if (arg.startsWith("-")) {
      return fail(`unknown option for tool check: ${arg}`, io.error);
    } else if (module === undefined) {
      module = arg;
    } else {
      return fail(`unexpected argument: ${arg}`, io.error);
    }
  }
  if (module === undefined) return fail("tool check needs a module path", io.error);
  const rootDir = resolve(root);
  const report = await checkTool({
    root: rootDir,
    module: resolve(module),
    inputs,
    network,
    ...(dataDir === undefined ? {} : { dataDir }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  io.log(format === "json" ? JSON.stringify(report, null, 2) : formatToolCheck(report));
  return report.ok ? 0 : 1;
}
