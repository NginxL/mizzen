/** Convert saved nbformat 4 notebooks without loading a kernel, renderer, or widget. */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { stringify } from "yaml";
import type { Diagnostic, SourcePos } from "../contracts/index.ts";
import { JsonPositionError, member, parseJsonWithPositions, type JsonNode } from "../surface/json-pos.ts";
import type { GeneratedImportAsset, ImportBlock, ImportedPage, Importer } from "./contract.ts";

const NOTEBOOK = /\.ipynb$/iu;
const IMAGE_TYPES = new Map([
  ["image/png", { extension: "png", header: /^89504e470d0a1a0a/u }],
  ["image/jpeg", { extension: "jpg", header: /^ffd8ff/u }],
  ["image/gif", { extension: "gif", header: /^47494638(?:37|39)61/u }],
  ["image/webp", { extension: "webp", header: /^52494646.{8}57454250/u }],
]);

function normalized(text: string): string {
  return text.replace(/\r\n?/gu, "\n");
}

function multiline(node: JsonNode | undefined): string | undefined {
  if (typeof node?.value === "string") return normalized(node.value);
  if (node?.items?.every((item) => typeof item.value === "string")) return normalized(node.items.map((item) => item.value).join(""));
  return undefined;
}

function imageBytes(value: JsonNode, header: RegExp): Buffer | undefined {
  const encoded = multiline(value)?.replace(/[\t\n ]/gu, "");
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) return undefined;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded || !header.test(bytes.subarray(0, 12).toString("hex"))) return undefined;
  return bytes;
}

function codeFence(text: string, language: string): string {
  const length = [...text.matchAll(/`+/gu)].reduce((max, run) => Math.max(max, run[0].length + 1), 3);
  const fence = "`".repeat(length);
  return `${fence}${language}\n${text}${text.endsWith("\n") ? "" : "\n"}${fence}`;
}

function outputText(text: string): string {
  const escaped = stripVTControlCharacters(text)
    .replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/\n/gu, "&#10;");
  return `<pre><code>${escaped}</code></pre>`;
}

function readNotebook(path: string, text: string, diagnostics: Diagnostic[]): ImportedPage | undefined {
  const point = { file: path, line: 1, column: 1, endLine: 1, endColumn: 1 };
  const error = (id: string, message: string, pos: SourcePos): void => {
    diagnostics.push({ id: `jupyter.${id}`, severity: "error", message, pos });
  };
  const warn = (id: string, message: string, node: JsonNode): void => {
    diagnostics.push({ id: `jupyter.${id}`, severity: "warning", message, pos: node.keySpan ?? node.span });
  };

  let root: JsonNode;
  try {
    root = parseJsonWithPositions(text, path);
  } catch (failure) {
    if (failure instanceof JsonPositionError) error("json", failure.message, failure.pos);
    else if (failure instanceof RangeError) error("json", "Notebook JSON is nested too deeply.", point);
    else throw failure;
    return undefined;
  }

  const version = member(root, "nbformat");
  const minor = member(root, "nbformat_minor");
  const cells = member(root, "cells");
  const metadata = member(root, "metadata");
  if (root.members === undefined || cells?.items === undefined || metadata?.members === undefined) {
    error("notebook", "Expected a notebook object with a cells array and metadata object.", (cells?.items === undefined ? cells : metadata)?.span ?? root.span);
    return undefined;
  }
  if (version?.value !== 4 || typeof minor?.value !== "number" || !Number.isSafeInteger(minor.value) || minor.value < 0) {
    error("version", "Expected nbformat 4 and a nonnegative integer nbformat_minor.", (version?.value !== 4 ? version : minor)?.span ?? root.span);
    return undefined;
  }

  const languageInfo = member(metadata, "language_info");
  const kernel = member(metadata, "kernelspec");
  const languageName = member(languageInfo, "name")?.value ?? member(kernel, "language")?.value;
  const language = typeof languageName === "string" && /^[a-z0-9][a-z0-9_+#.-]*$/iu.test(languageName) ? languageName : "";
  const title = member(metadata, "title")?.value;
  const kernelName = member(kernel, "name")?.value;
  const notebook = { nbformat: 4, nbformatMinor: minor.value, ...(language === "" ? {} : { language }),
    ...(typeof kernelName === "string" ? { kernel: kernelName } : {}) };
  const frontMatter = stringify({ ...(typeof title === "string" && title.trim() !== "" ? { title } : {}), notebook });
  const fragments = [`---\n${frontMatter}---\n\n`];
  let nextLine = fragments[0]!.split("\n").length;
  const sourceRanges: NonNullable<ImportedPage["sourceRanges"]>[number][] = [];
  const generatedAssets: GeneratedImportAsset[] = [];
  const blocks: ImportBlock[] = [];

  function append(text: string, pos: SourcePos): void {
    const lastLine = nextLine + text.split("\n").length - 1;
    sourceRanges.push({ firstLine: nextLine, lastLine, pos });
    fragments.push(`${text}\n\n`);
    nextLine = lastLine + 2;
  }

  function renderOutput(output: JsonNode): void {
    const type = member(output, "output_type")?.value;
    if (type === "stream" || type === "error") {
      const traceback = member(output, "traceback");
      const text = type === "stream" ? multiline(member(output, "text"))
        : traceback?.items?.every((item) => typeof item.value === "string")
          ? normalized(traceback.items.map((item) => item.value).join("\n")) : undefined;
      if (text === undefined) warn("output-invalid", "Stored output has no valid text.", output);
      else append(outputText(text), output.span);
      return;
    }
    if (type !== "display_data" && type !== "execute_result") {
      warn("output-type", "Unsupported stored output type; omitted.", member(output, "output_type") ?? output);
      return;
    }
    const data = member(output, "data");
    if (data?.members === undefined || data.members.size === 0) {
      warn("output-invalid", "Expected a nonempty stored MIME bundle.", data ?? output);
      return;
    }
    for (const [mime, value] of data.members) {
      if (mime === "text/plain") {
        const text = multiline(value);
        if (text === undefined) warn("output-invalid", "Expected stored text/plain to be a string or string array.", value);
        else append(outputText(text), value.span);
        continue;
      }
      const image = IMAGE_TYPES.get(mime);
      if (image === undefined) {
        warn("output-mime", `Unsupported stored MIME type ${JSON.stringify(mime)}; omitted.`, value);
        continue;
      }
      const contents = imageBytes(value, image.header);
      if (contents === undefined) {
        warn("output-invalid", `Stored ${mime} is not valid base64 with the expected image signature; omitted.`, value);
        continue;
      }
      const destination = `assets/notebooks/${createHash("sha256").update(contents).digest("hex")}.${image.extension}`;
      generatedAssets.push({ destination, contents });
      append(`![Stored notebook output](/${destination})`, value.span);
    }
  }

  for (const cell of cells.items) {
    const type = member(cell, "cell_type");
    if (type?.value !== "markdown" && type?.value !== "code") {
      warn("cell-type", "Unsupported or missing notebook cell type; omitted.", type ?? cell);
      continue;
    }
    const source = member(cell, "source");
    const text = multiline(source);
    if (source === undefined || text === undefined) warn("cell-source", "Expected a cell source string or string array.", source ?? cell);
    else {
      blocks.push({ line: cell.span.line, status: "full" });
      append(type.value === "code" ? codeFence(text, language) : text, source.span);
    }
    if (type.value === "markdown") {
      const attachments = member(cell, "attachments");
      if (attachments !== undefined && attachments.members?.size !== 0) warn("attachments", "Markdown cell attachments are not imported.", attachments);
      continue;
    }
    const outputs = member(cell, "outputs");
    if (outputs?.items === undefined) warn("outputs", "Expected a code cell outputs array.", outputs ?? cell);
    else for (const output of outputs.items) renderOutput(output);
  }

  return { source: path, destination: path.replace(NOTEBOOK, ".md"), contents: `${fragments.join("").trimEnd()}\n`,
    generatedAssets, blocks, sourceRanges };
}

export const jupyterImporter: Importer = {
  name: "jupyter",
  description: "a folder of saved Jupyter notebooks (nbformat 4)",
  import(source) {
    const notebooks = source.files.filter((path) => NOTEBOOK.test(path) && !path.split("/").includes(".ipynb_checkpoints")).sort();
    const diagnostics: Diagnostic[] = [];
    const pages = notebooks.flatMap((path) => readNotebook(path, source.read(path), diagnostics) ?? []);
    if (notebooks.length === 0) diagnostics.push({ id: "jupyter.no-notebooks", severity: "error", message: "No saved .ipynb notebooks found." });
    return {
      files: notebooks.map((path) => ({ path, kind: "content" })), pages, assets: [],
      config: { contents: "title: Jupyter Notebooks\n" }, diagnostics,
    };
  },
};
