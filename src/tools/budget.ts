import type { Diagnostic, SourcePos } from "../contracts/index.ts";

/** The default byte budget of a tool's minified module graph. */
export const DEFAULT_MODULE_BYTES = 256 * 1024;

/** The default byte limit of a tool's data files, counted together and apart from the module budget. */
export const DEFAULT_DATA_BYTES = 10 * 1024 * 1024;

/** The sizes measured for one tool. */
export interface ToolSizes {
  /** The tool's name, for messages. */
  readonly tool: string;
  /** Bytes of the minified module graph. */
  readonly moduleBytes: number;
  /** Bytes of the declared data files. */
  readonly dataBytes: number;
  readonly maxModuleBytes: number;
  readonly maxDataBytes: number;
  readonly pos?: SourcePos;
}

/** A byte count for people: whole bytes below 1 KB, else kilobytes or megabytes with one decimal. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Checks the module graph against its budget and returns the diagnostics: `tool.over-budget` when the minified graph is
 * larger than `maxModuleBytes`, and `tool.data-over-budget` when the data files together are larger than the data limit.
 * Data files are never counted against the module budget.
 */
export function checkBudget(sizes: ToolSizes): Diagnostic[] {
  const out: Diagnostic[] = [];
  const at = sizes.pos === undefined ? {} : { pos: sizes.pos };
  if (sizes.moduleBytes > sizes.maxModuleBytes) {
    out.push({
      id: "tool.over-budget",
      severity: "error",
      message: `Tool "${sizes.tool}" is ${sizes.moduleBytes} bytes (${formatBytes(sizes.moduleBytes)}) after minifying, over the allowed ${sizes.maxModuleBytes} bytes (${formatBytes(sizes.maxModuleBytes)}).`,
      ...at,
      help: "Import less, drop a large package, or raise `maxBytes` in the page's `tool:` front matter.",
    });
  }
  if (sizes.dataBytes > sizes.maxDataBytes) {
    out.push({
      id: "tool.data-over-budget",
      severity: "error",
      message: `The data files of tool "${sizes.tool}" are ${sizes.dataBytes} bytes (${formatBytes(sizes.dataBytes)}), over the allowed ${sizes.maxDataBytes} bytes (${formatBytes(sizes.maxDataBytes)}).`,
      ...at,
      help: "Declare fewer or smaller data files.",
    });
  }
  return out;
}

/** The measured sizes as one `info` diagnostic for the build report. */
export function sizeReport(sizes: ToolSizes): Diagnostic {
  return {
    id: "tool.size",
    severity: "info",
    message: `Tool "${sizes.tool}": module ${sizes.moduleBytes} bytes of ${sizes.maxModuleBytes} allowed (${formatBytes(sizes.moduleBytes)}), data ${sizes.dataBytes} bytes of ${sizes.maxDataBytes} allowed (${formatBytes(sizes.dataBytes)}).`,
    ...(sizes.pos === undefined ? {} : { pos: sizes.pos }),
  };
}
