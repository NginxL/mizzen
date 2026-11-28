/**
 * The tool contract: what a page's tool module exports and what it gets and returns. A tool module is pure logic that
 * runs in a browser module, in a worker, or in Node, so nothing here names a DOM type or a theme type. The theme loads
 * the module, draws the inputs, and renders the result; the module only turns an input into data.
 *
 * The contract version is `TOOL_CONTRACT_VERSION`, exported from the contracts entry beside the theme version numbers.
 */

/** The ways a tool can be given something to work on. */
export type ToolInputKind = "file" | "paste" | "url";

/**
 * One input, tagged by `kind`.
 *
 * A `url` input carries `value`, the text the page read from its own address: either the value of a query parameter
 * named `input`, or the part after `#`. The page shares an input by writing `encodeURIComponent(text)` after `#`
 * (or after `?input=`) and passes `decodeURIComponent(...)` of it to the module. The fragment is never sent to a
 * server, so it suits input that should stay on the machine. A fragment that does not decode is never passed to
 * `run`: the page reports it as an input error.
 */
export type ToolInput =
  | {
      readonly kind: "file";
      /** The file's name as the reader chose it. */
      readonly name: string;
      /** The media type the browser reported; empty when it reported none. */
      readonly type: string;
      readonly bytes: Uint8Array;
    }
  | { readonly kind: "paste"; readonly text: string }
  | { readonly kind: "url"; readonly value: string };

/** What a tool module may use while it runs. There is no DOM and no global `document`. */
export interface ToolContext {
  /** Aborted when the reader cancels or the page goes away; a long run should stop soon after. */
  readonly signal: AbortSignal;
  /** Reads a data file the page declared, by its name relative to the site source. Rejects for a name that was not declared. */
  readonly data: (name: string) => Promise<Uint8Array>;
  /** The platform `fetch`; present only when the page declares `network: true`. */
  readonly fetch?: typeof fetch;
}

/** How a run ended. `no-data` means the input was valid and held nothing to report; `error` carries the reason in `message`. */
export type ToolStatus = "ok" | "no-data" | "error";

/** One label and number pair of a result summary. */
export interface ToolSummaryItem {
  readonly label: string;
  readonly value: number;
}

/** A named set of records, by their index in `records`. */
export interface ToolGroup {
  readonly label: string;
  readonly records: readonly number[];
}

/** A file the reader can save: text or bytes, never both. */
export type ToolDownload =
  | { readonly name: string; readonly mediaType: string; readonly text: string; readonly bytes?: undefined }
  | { readonly name: string; readonly mediaType: string; readonly bytes: Uint8Array; readonly text?: undefined };

/** The result of one run: data only, with no markup and no rendering hint. */
export interface ToolResult {
  readonly status: ToolStatus;
  /** One plain-text sentence a reader can be shown for any status. */
  readonly message: string;
  /** Objects whose shape the module's `recordsSchema` describes. */
  readonly records: readonly Readonly<Record<string, unknown>>[];
  /** Totals to show beside the records. */
  readonly summary?: readonly ToolSummaryItem[];
  /** A grouping of `records` by index. */
  readonly groups?: readonly ToolGroup[];
  /** Files the reader may save. */
  readonly downloads?: readonly ToolDownload[];
}

/** The module a page's `tool` front matter names: its default export, or the named export `tool`. */
export interface ToolModule {
  /** The contract version the module was written against; the engine and the theme refuse a newer one. */
  readonly contractVersion: number;
  /** A short name for the tool, for messages. */
  readonly name: string;
  /** The input kinds the module accepts, at least one. */
  readonly inputs: readonly ToolInputKind[];
  /** Media types and extensions the `file` input takes, such as `text/csv` or `.csv`. */
  readonly accept?: readonly string[];
  /** The largest input, in bytes, the page should hand over. */
  readonly maxInputBytes?: number;
  /** The URL of the JSON Schema that describes each record, a local file name or an `https` URL. */
  readonly recordsSchema?: string;
  /** Does the work for one input. It must not touch the DOM. */
  readonly run: (input: ToolInput, context: ToolContext) => Promise<ToolResult>;
}
