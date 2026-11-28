import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Ajv2020 as Ajv2020Class } from "ajv/dist/2020.js";
import { TOOL_CONTRACT_VERSION } from "../contracts/version.ts";
import type { ToolContext, ToolInput, ToolInputKind, ToolModule, ToolResult } from "../contracts/tool.ts";
import type { Diagnostic } from "../contracts/index.ts";
import { buildToolModule } from "./build-module.ts";
import { checkBudget, DEFAULT_DATA_BYTES, DEFAULT_MODULE_BYTES, sizeReport } from "./budget.ts";
import { checkPurity } from "./purity.ts";

const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as typeof Ajv2020Class;
const resultSchema = JSON.parse(readFileSync(new URL("../../schema/tool-result.schema.json", import.meta.url), "utf8")) as object;
const validateResult = new Ajv2020({ strict: true, allErrors: true }).compile(resultSchema);

/** The input kinds a module may declare. */
const KINDS: readonly ToolInputKind[] = ["file", "paste", "url"];

/** The default time one run may take, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 10_000;

/** One input to run, read from a file. */
export interface CheckInput {
  readonly kind: ToolInputKind;
  /** The file whose bytes (`file`) or text (`paste`, `url`) is the input. */
  readonly file: string;
}

/** What `mizzen tool check` does. */
export interface ToolCheckOptions {
  /** Site root: `node_modules` resolves from here, and relative imports stay inside it. */
  readonly root: string;
  /** The module to check, a path inside `root`. */
  readonly module: string;
  readonly inputs: readonly CheckInput[];
  /** The folder `context.data(name)` reads from, by the declared name or its base name. */
  readonly dataDir?: string;
  /** True when `--network` was passed: `fetch` is then allowed and given to the module. */
  readonly network: boolean;
  readonly timeoutMs?: number;
}

/** One run of the module. */
export interface CheckRun {
  readonly input: string;
  readonly status?: string;
  readonly message?: string;
  readonly records?: number;
  readonly ms: number;
}

/** What the check found. */
export interface ToolCheckReport {
  readonly ok: boolean;
  readonly module: string;
  readonly name?: string;
  readonly contractVersion?: number;
  readonly runs: readonly CheckRun[];
  readonly diagnostics: readonly Diagnostic[];
}

/** True for a plain mapping. */
function isMapping(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A result with `Uint8Array` download bytes turned into base64, the form the schema describes. */
function serialisable(result: unknown): unknown {
  if (!isMapping(result) || !Array.isArray(result.downloads)) return result;
  const downloads = result.downloads.map((item: unknown) => (isMapping(item) && item.bytes instanceof Uint8Array ? { ...item, bytes: Buffer.from(item.bytes).toString("base64") } : item));
  return { ...result, downloads };
}

/** Checks the exported shape of a module and returns the diagnostics. */
function checkShape(value: unknown, error: (id: string, message: string) => void): ToolModule | undefined {
  if (!isMapping(value)) {
    error("tool.check-exports", "The module must export a ToolModule as its default export or as a named export `tool`.");
    return undefined;
  }
  let ok = true;
  const bad = (message: string): void => {
    ok = false;
    error("tool.check-exports", message);
  };
  const version = value.contractVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) bad("`contractVersion` must be a positive whole number.");
  else if (version > TOOL_CONTRACT_VERSION) {
    ok = false;
    error("tool.check-version", `The module declares contract version ${version}, newer than the ${TOOL_CONTRACT_VERSION} this mizzen supports.`);
  }
  if (typeof value.name !== "string" || value.name === "") bad("`name` must be a non-empty string.");
  if (!Array.isArray(value.inputs) || value.inputs.length === 0 || value.inputs.some((kind) => !KINDS.includes(kind as ToolInputKind))) bad('`inputs` must list at least one of "file", "paste", "url".');
  if (typeof value.run !== "function") bad("`run` must be a function.");
  if (value.accept !== undefined && (!Array.isArray(value.accept) || value.accept.some((item) => typeof item !== "string"))) bad("`accept` must be a list of strings.");
  if (value.maxInputBytes !== undefined && !(typeof value.maxInputBytes === "number" && Number.isInteger(value.maxInputBytes) && value.maxInputBytes > 0)) bad("`maxInputBytes` must be a positive whole number.");
  if (value.recordsSchema !== undefined && typeof value.recordsSchema !== "string") bad("`recordsSchema` must be a string.");
  return ok ? (value as unknown as ToolModule) : undefined;
}

/** A context for a run: data read from `dataDir`, and `fetch` only when allowed. */
function contextFor(signal: AbortSignal, dataDir: string | undefined, network: boolean): ToolContext {
  return {
    signal,
    data: async (name: string): Promise<Uint8Array> => {
      if (dataDir === undefined) throw new Error(`The data file "${name}" cannot be read: pass --data <dir>.`);
      for (const candidate of [name, basename(name)]) {
        const file = resolve(dataDir, candidate);
        const rel = relative(dataDir, file);
        if (rel === ".." || rel.startsWith(`..${sep}`) || rel === "") continue;
        try {
          return new Uint8Array(await readFile(file));
        } catch {
          // Try the next spelling.
        }
      }
      throw new Error(`The data file "${name}" is not in ${dataDir}.`);
    },
    ...(network ? { fetch: globalThis.fetch } : {}),
  };
}

/** Reads one input from its file. */
async function readInput(input: CheckInput): Promise<ToolInput> {
  const bytes = new Uint8Array(await readFile(input.file));
  if (input.kind === "file") return { kind: "file", name: basename(input.file), type: "", bytes };
  const text = new TextDecoder().decode(bytes);
  return input.kind === "paste" ? { kind: "paste", text } : { kind: "url", value: text };
}

/** The empty input of a kind, for a run with no `--input`. */
function emptyInput(kind: ToolInputKind): ToolInput {
  if (kind === "file") return { kind: "file", name: "empty", type: "", bytes: new Uint8Array() };
  return kind === "paste" ? { kind: "paste", text: "" } : { kind: "url", value: "" };
}

/**
 * Builds the module as the site build does, imports it in Node (which has no DOM), checks the exported shape, runs it
 * once per input with a timeout and an `AbortSignal`, and validates each result against `schema/tool-result.schema.json`
 * and, when the module names a local file, its records against `recordsSchema`. It opens no network connection unless the
 * module needs `fetch` and `network` is true.
 */
export async function checkTool(options: ToolCheckOptions): Promise<ToolCheckReport> {
  const module = relative(options.root, resolve(options.root, options.module)).split(sep).join("/");
  const diagnostics: Diagnostic[] = [];
  const runs: CheckRun[] = [];
  const add = (id: string, message: string, help?: string): void => {
    diagnostics.push({ id, severity: "error", message, ...(help === undefined ? {} : { help }) });
  };
  const finish = (name?: string, contractVersion?: number): ToolCheckReport => ({
    ok: !diagnostics.some((d) => d.severity === "error"),
    module,
    ...(name === undefined ? {} : { name }),
    ...(contractVersion === undefined ? {} : { contractVersion }),
    runs,
    diagnostics,
  });

  const built = await buildToolModule({ root: options.root, source: options.root, module, base: "" });
  diagnostics.push(...built.diagnostics);
  diagnostics.push(...(await checkPurity({ root: options.root, sources: built.sources, network: options.network })));
  if (diagnostics.some((d) => d.severity === "error")) return finish();
  const sizes = { tool: built.name, moduleBytes: built.bytes, dataBytes: 0, maxModuleBytes: DEFAULT_MODULE_BYTES, maxDataBytes: DEFAULT_DATA_BYTES };
  diagnostics.push(...checkBudget(sizes), sizeReport(sizes));

  const out = mkdtempSync(join(tmpdir(), "mizzen-tool-"));
  try {
    for (const [path, text] of built.files) {
      mkdirSync(dirname(join(out, path)), { recursive: true });
      writeFileSync(join(out, path), text);
    }
    let loaded: Record<string, unknown>;
    try {
      loaded = (await import(pathToFileURL(join(out, built.entry)).href)) as Record<string, unknown>;
    } catch (err) {
      add("tool.check-load", `The module cannot be imported in Node: ${err instanceof Error ? err.message : String(err)}`, "A tool module must not need a DOM or a browser global at load time.");
      return finish();
    }
    const shape = checkShape(loaded.default ?? loaded.tool, add);
    if (shape === undefined) {
      const version = isMapping(loaded.default ?? loaded.tool) ? (loaded.default ?? loaded.tool as Record<string, unknown>) : undefined;
      const declared = isMapping(version) && typeof version.contractVersion === "number" ? version.contractVersion : undefined;
      return finish(undefined, declared);
    }

    let validateRecord: ((record: unknown) => boolean) | undefined;
    let recordErrors: () => string = () => "";
    if (shape.recordsSchema !== undefined && !/^https?:/i.test(shape.recordsSchema)) {
      const file = resolve(dirname(resolve(options.root, module)), shape.recordsSchema);
      try {
        const schema = JSON.parse(await readFile(file, "utf8")) as object;
        const compiled = new Ajv2020({ strict: false, allErrors: true }).compile(schema);
        validateRecord = (record) => compiled(record) === true;
        recordErrors = () => JSON.stringify(compiled.errors);
      } catch (err) {
        add("tool.check-records", `The records schema "${shape.recordsSchema}" cannot be used: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const wanted: { readonly label: string; readonly read: () => Promise<ToolInput> }[] =
      options.inputs.length === 0
        ? [{ label: `empty ${shape.inputs[0]!}`, read: async () => emptyInput(shape.inputs[0]!) }]
        : options.inputs.map((input) => ({ label: `${input.kind}=${input.file}`, read: () => readInput(input) }));
    for (const [index, item] of wanted.entries()) {
      let input: ToolInput;
      try {
        input = await item.read();
      } catch {
        add("tool.check-input", `The input "${item.label}" cannot be read.`);
        continue;
      }
      if (!shape.inputs.includes(input.kind)) {
        add("tool.check-input", `The module does not accept a ${input.kind} input; it declares ${shape.inputs.join(", ")}.`);
        continue;
      }
      if (input.kind === "file" && shape.maxInputBytes !== undefined && input.bytes.byteLength > shape.maxInputBytes) {
        add("tool.check-input", `The file input "${item.label}" is ${input.bytes.byteLength} bytes, over the module's maxInputBytes of ${shape.maxInputBytes}.`);
        continue;
      }
      const controller = new AbortController();
      const started = performance.now();
      const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          shape.run(input, contextFor(controller.signal, options.dataDir, options.network)),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error("timeout"));
            }, timeout);
          }),
        ]);
        const ms = Math.round(performance.now() - started);
        const plain = serialisable(result);
        if (!validateResult(plain)) {
          add("tool.check-result", `Run ${index + 1} (${item.label}) returned an invalid result: ${JSON.stringify(validateResult.errors)}`, "See schema/tool-result.schema.json.");
          runs.push({ input: item.label, ms });
          continue;
        }
        const ok = result as ToolResult;
        if (validateRecord !== undefined) {
          for (const [at, record] of ok.records.entries()) {
            if (!validateRecord(record)) {
              add("tool.check-records", `Record ${at} of run ${index + 1} does not match the records schema: ${recordErrors()}`);
              break;
            }
          }
        }
        runs.push({ input: item.label, status: ok.status, message: ok.message, records: ok.records.length, ms });
      } catch (err) {
        const ms = Math.round(performance.now() - started);
        runs.push({ input: item.label, ms });
        if (err instanceof Error && err.message === "timeout") add("tool.check-timeout", `Run ${index + 1} (${item.label}) did not finish within ${timeout} ms.`, "Stop on `context.signal`, or do less work per input.");
        else add("tool.check-run", `Run ${index + 1} (${item.label}) threw: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    }
    return finish(shape.name, shape.contractVersion);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

/** The report as text: one line per run and per diagnostic, and a closing verdict. */
export function formatToolCheck(report: ToolCheckReport): string {
  const lines: string[] = [];
  if (report.name !== undefined) lines.push(`${report.name} (${report.module}, contract ${report.contractVersion})`);
  else lines.push(report.module);
  for (const run of report.runs) {
    lines.push(run.status === undefined ? `  run ${run.input}: failed (${run.ms} ms)` : `  run ${run.input}: ${run.status}, ${run.records} records, ${run.ms} ms - ${run.message}`);
  }
  for (const d of report.diagnostics) lines.push(`${d.severity} ${d.id}: ${d.message}${d.pos === undefined ? "" : ` (${d.pos.file}:${d.pos.line}:${d.pos.column})`}`);
  lines.push(report.ok ? "tool check passed" : "tool check failed");
  return lines.join("\n");
}
