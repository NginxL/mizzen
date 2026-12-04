/**
 * The interactive example declaration: a page's opt-in `example:` front matter key names one folder of source files,
 * its entry, language, pinned runtime and dependencies, an approved sandbox profile for the local runner, the
 * providers a consumer may open, and the fallback explanation.
 *
 * Parsing is local and synchronous after the files are read: it resolves no package and reaches no network, so an
 * invalid declaration is refused with a positioned diagnostic before any payload is built. Files are published only
 * when the declaration lists them, and only from inside its folder.
 */
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { Diagnostic, ExampleAsset, ExampleEmbed, ExampleError, ExampleProvider, ExampleSourceFile, ExampleState, InteractiveExample } from "../contracts/index.ts";
import type { SourcePos } from "../contracts/source.ts";
import { sitePathProblem } from "../permissions/match.ts";
import { discover } from "../content/discover.ts";
import { parseFrontMatter } from "../content/frontmatter.ts";
import { frontMatterKeySpan } from "../knowledge/span.ts";
import { loadConfig } from "../config/load.ts";
import { resolve } from "node:path";
import type { SandboxProfile, SandboxReceipt } from "../contracts/permissions.ts";
import { parseSandboxProfile } from "../runtime/sandbox-profile.ts";

/** The lock an explicit `mizzen examples embeds lock` writes; a normal build reads it and resolves nothing. */
export const INTERACTIVE_LOCK_FILE = ".mizzen-interactive.json";

/** One locked example: the declaration digest, the pinned inputs, the file digests, and the last receipt. */
export interface InteractiveLockEntry {
  readonly declaration: string;
  readonly runtime: ExampleDeclaration["runtime"];
  readonly dependencies: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, string>>;
  readonly receipt?: SandboxReceipt;
  /** The positioned failure the last run left, when it did not finish cleanly. */
  readonly error?: ExampleError;
}

/** Every locked example, keyed by its stable name. */
export interface InteractiveLock {
  readonly version: 1;
  readonly examples: Readonly<Record<string, InteractiveLockEntry>>;
}

/** The entry a declaration and its files must match: a changed input is a changed lock. */
export function interactiveLockEntry(declaration: ExampleDeclaration, files: readonly ExampleFile[]): InteractiveLockEntry {
  const digests: Record<string, string> = {};
  for (const file of files) digests[file.path] = file.sha256;
  return {
    declaration: declarationDigest(declaration),
    runtime: declaration.runtime,
    dependencies: sortedRecord(declaration.dependencies),
    files: digests,
  };
}

/** The one reason an entry does not match the declaration, or `undefined` when it does. */
export function lockMismatch(entry: InteractiveLockEntry, expected: InteractiveLockEntry): string | undefined {
  if (entry.declaration !== expected.declaration) return "its declaration changed";
  if (entry.runtime.name !== expected.runtime.name || entry.runtime.version !== expected.runtime.version) return "its runtime changed";
  if (JSON.stringify(entry.dependencies) !== JSON.stringify(expected.dependencies)) return "its dependencies changed";
  if (JSON.stringify(entry.files) !== JSON.stringify(expected.files)) return "a published file changed";
  return undefined;
}

function isLockEntry(value: unknown): value is InteractiveLockEntry {
  if (!isRecord(value)) return false;
  if (typeof value.declaration !== "string" || !/^[0-9a-f]{64}$/.test(value.declaration)) return false;
  if (!isRecord(value.runtime) || typeof value.runtime.name !== "string" || typeof value.runtime.version !== "string") return false;
  if (!isRecord(value.dependencies) || Object.values(value.dependencies).some((version) => typeof version !== "string")) return false;
  if (!isRecord(value.files) || Object.values(value.files).some((digest) => typeof digest !== "string")) return false;
  if (value.receipt !== undefined && !isRecord(value.receipt)) return false;
  if (value.error !== undefined) {
    if (!isRecord(value.error) || typeof value.error.code !== "string" || typeof value.error.message !== "string" || !isRecord(value.error.pos)) return false;
    const pos = value.error.pos;
    if (typeof pos.file !== "string" || typeof pos.line !== "number" || typeof pos.column !== "number") return false;
  }
  return true;
}

/** Reads the lock; a missing file is no lock, and a malformed one is a problem a build reports once. */
export async function readInteractiveLock(root: string): Promise<{ readonly lock?: InteractiveLock; readonly problem?: string }> {
  const contents = await readFile(join(root, INTERACTIVE_LOCK_FILE), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (contents === undefined) return {};
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch (error) {
    return { problem: `Cannot read ${INTERACTIVE_LOCK_FILE}: ${error instanceof Error ? error.message : String(error)}.` };
  }
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.examples)) {
    return { problem: `Cannot read ${INTERACTIVE_LOCK_FILE}: expected a version 1 examples object.` };
  }
  const examples: Record<string, InteractiveLockEntry> = {};
  for (const name of Object.keys(value.examples).sort()) {
    const entry = value.examples[name];
    if (!NAME.test(name) || !isLockEntry(entry)) {
      return { problem: `Cannot read ${INTERACTIVE_LOCK_FILE}: the entry for "${name}" is malformed.` };
    }
    examples[name] = entry;
  }
  return { lock: { version: 1, examples } };
}

/** The lock text, with a fixed key order: two runs with the same inputs write the same bytes. */
export function interactiveLockText(lock: InteractiveLock): string {
  const examples: Record<string, unknown> = {};
  for (const name of Object.keys(lock.examples).sort()) {
    const entry = lock.examples[name]!;
    examples[name] = {
      declaration: entry.declaration,
      runtime: entry.runtime,
      dependencies: sortedRecord(entry.dependencies),
      files: sortedRecord(entry.files),
      ...(entry.receipt === undefined ? {} : { receipt: entry.receipt }),
      ...(entry.error === undefined ? {} : { error: entry.error }),
    };
  }
  return `${JSON.stringify({ version: 1, examples }, null, 2)}\n`;
}

/** Writes the lock atomically: one staging folder, then one rename. Only the explicit lock step calls this. */
export async function writeInteractiveLock(root: string, lock: InteractiveLock): Promise<void> {
  const staging = await mkdtemp(join(root, ".mizzen-interactive-"));
  try {
    const file = join(staging, INTERACTIVE_LOCK_FILE);
    await writeFile(file, interactiveLockText(lock));
    await rename(file, join(root, INTERACTIVE_LOCK_FILE));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/**
 * The positioned error a failed run leaves. The runner's stderr is searched for its own `file:line:column`, so a
 * reader lands on the failing source line; without one, the entry file's first line is the position.
 */
export function exampleErrorOf(
  declaration: ExampleDeclaration,
  run: { readonly status: string; readonly stderr: string },
): ExampleError | undefined {
  if (run.status === "ok") return undefined;
  const matches = [...run.stderr.matchAll(/(?:^|\n)([^\s:]+):(\d+):(\d+)(?::|\s|$)/g)];
  const match = matches.at(-1);
  const path = match?.[1]?.replace(/^\.\//, "");
  const line = match === undefined ? 1 : Number(match[2]);
  const column = match === undefined ? 1 : Number(match[3]);
  const message = run.stderr.trim() === "" ? `The example runner ended with status ${run.status}.` : run.stderr.trim();
  return {
    code: "example.run-failed",
    message,
    pos: {
      file: path === undefined ? `${declaration.dir}/${declaration.entry}` : `${declaration.dir}/${path}`,
      line,
      column,
      endLine: line,
      endColumn: column + 1,
    },
  };
}

/** The fallback state of an example whose declaration is valid but has no provider or run yet. */
const UNSUPPORTED_STATE: ExampleState = "unsupported";

/** Every state a renderer may show, in the order the contract documents them. */
export const EXAMPLE_STATES: readonly ExampleState[] = ["loading", "ready", "failed", "unsupported"];

/** A provider a declaration may opt into, in payload order. */
export const EXAMPLE_PROVIDERS: readonly ExampleProvider[] = ["stackblitz", "codesandbox"];

/** One file the declaration lists, with its text and digest. */
export interface ExampleFile {
  /** Path inside the example folder, with `/` separators. */
  readonly path: string;
  readonly code: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly language: string;
}

/** A validated runnable example declaration. */
export interface ExampleDeclaration {
  readonly version: 1;
  readonly name: string;
  /** The example folder, relative to the site source folder. */
  readonly dir: string;
  readonly entry: string;
  readonly language: string;
  /** The listed files, in path order. */
  readonly files: readonly string[];
  /** Pinned dependency versions, in name order. */
  readonly dependencies: Readonly<Record<string, string>>;
  readonly runtime: { readonly name: string; readonly version: string };
  readonly runner: {
    readonly command: string;
    readonly args: readonly string[];
    readonly profile: SandboxProfile;
    readonly env?: Readonly<Record<string, string>>;
  };
  readonly fallback: string;
  /** Providers the page opts into; empty means no active link or embed. */
  readonly embeds: readonly ExampleProvider[];
}

/** What {@link parseExampleDeclaration} needs. */
export interface ParseExampleOptions {
  /** The front matter value: untrusted. */
  readonly raw: unknown;
  /** The page file, relative to the repository root, for diagnostics. */
  readonly file: string;
  /** The whole page source, so a diagnostic points at the `example` key. */
  readonly text: string;
  /** Absolute site source folder; `dir` is resolved under it. */
  readonly sourceDir: string;
  /** Where the page declared the example. */
  readonly pos: SourcePos;
}

/** A declaration and the files it read, or every problem that stopped it. */
export interface ParsedExample {
  readonly declaration?: ExampleDeclaration;
  readonly files?: readonly ExampleFile[];
  readonly diagnostics: readonly Diagnostic[];
}

const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const LOCKED_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const RUNTIME = /^([a-z][a-z0-9-]*)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
/** A path segment or file name that names a credential rather than example source. */
const SECRET_NAME = /(?:^|[._/-])(?:secret|secrets|credential|credentials|password|passwords|token|tokens|private|private[-_]?key|id_rsa|id_ed25519)(?:[._/-]|$)/i;
const SECRET_EXTENSION = /\.(?:pem|key|p12|pfx)$/i;
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sortedRecord(value: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(value).sort()) out[key] = value[key]!;
  return out;
}

/** The language a filename implies, for the static listing and the generated files. */
export function languageOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  const known: Readonly<Record<string, string>> = {
    cjs: "javascript", css: "css", html: "html", js: "javascript", json: "json", jsx: "jsx", md: "markdown",
    mjs: "javascript", ts: "typescript", tsx: "tsx", txt: "text", vue: "vue", yaml: "yaml", yml: "yaml",
  };
  return known[extension] ?? (extension === "" ? "text" : extension);
}

/** The example folder's path for a name, relative to the source folder. */
export function exampleDirOf(name: string): string {
  return `_examples/${name}`;
}

/** The public URL of one published file: content-addressed, so the digest is part of the address. */
export function exampleAssetUrl(base: string, name: string, sha256: string, path: string): string {
  return `${base}/examples/${name}/${sha256}/${path}`;
}

/** The SHA-256 of text or bytes, as 64 lowercase hex characters. */
export function sha256Of(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The normalized declaration digest the lock records; two declarations share a lock only when this matches. */
export function declarationDigest(declaration: ExampleDeclaration): string {
  return sha256Of(JSON.stringify({
    version: declaration.version,
    name: declaration.name,
    dir: declaration.dir,
    entry: declaration.entry,
    language: declaration.language,
    files: declaration.files,
    dependencies: sortedRecord(declaration.dependencies),
    runtime: declaration.runtime,
    runner: {
      command: declaration.runner.command,
      args: declaration.runner.args,
      profile: declaration.runner.profile,
      ...(declaration.runner.env === undefined ? {} : { env: sortedRecord(declaration.runner.env) }),
    },
    fallback: declaration.fallback,
    embeds: declaration.embeds,
  }));
}

/** The published files and digests of a declaration, in path order. */
export function assetsOf(base: string, declaration: ExampleDeclaration, files: readonly ExampleFile[]): readonly ExampleSourceFile[] {
  return files.map((file) => ({
    path: file.path,
    language: file.language,
    code: file.code,
    sha256: file.sha256,
    url: exampleAssetUrl(base, declaration.name, file.sha256, file.path),
  }));
}

/** The asset summaries a host checks without the code. */
export function exampleAssetsOf(base: string, declaration: ExampleDeclaration, files: readonly ExampleFile[]): readonly ExampleAsset[] {
  return files.map((file) => ({
    path: file.path,
    url: exampleAssetUrl(base, declaration.name, file.sha256, file.path),
    sha256: file.sha256,
    bytes: file.bytes,
  }));
}

function problem(pos: SourcePos, message: string, help?: string): Diagnostic {
  return { id: "example.invalid", severity: "error", message, pos, ...(help === undefined ? {} : { help }) };
}

function fileProblem(pos: SourcePos, message: string, help: string): Diagnostic {
  return { id: "example.file", severity: "error", message, pos, help };
}

/** Reads a declaration's listed files, refusing a path that escapes the folder or names a credential. */
export async function readExampleFiles(
  sourceDir: string,
  declaration: ExampleDeclaration,
  pos: SourcePos,
): Promise<{ readonly files?: readonly ExampleFile[]; readonly diagnostics: readonly Diagnostic[] }> {
  const folder = join(sourceDir, declaration.dir);
  const files: ExampleFile[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const path of declaration.files) {
    const full = join(folder, path);
    const stats = await lstat(full).catch(() => undefined);
    if (stats === undefined) {
      diagnostics.push(fileProblem(pos, `The example file "${path}" is listed but does not exist in "${declaration.dir}".`, "Add the file, or remove it from `files`."));
      continue;
    }
    if (!stats.isFile() || stats.isSymbolicLink()) {
      diagnostics.push(fileProblem(pos, `The example file "${path}" is not a regular file.`, "List a regular file inside the example folder."));
      continue;
    }
    const bytes = await readFile(full);
    if (bytes.includes(0)) {
      diagnostics.push(fileProblem(pos, `The example file "${path}" is binary; an interactive example publishes text.`, "Remove it from `files`, or convert it to text."));
      continue;
    }
    const code = bytes.toString("utf8");
    if (PRIVATE_KEY.test(code)) {
      diagnostics.push(fileProblem(pos, `The example file "${path}" contains a private key.`, "Remove the key; an example payload must not carry a credential."));
      continue;
    }
    files.push({
      path,
      code,
      sha256: sha256Of(bytes),
      bytes: bytes.length,
      language: languageOf(path),
    });
  }
  return { ...(diagnostics.length === 0 ? { files } : {}), diagnostics };
}

/** True when every path segment is a visible file name that names no credential. */
export function safeExamplePath(path: string): boolean {
  return !path.split("/").some((segment) => segment.startsWith(".") || SECRET_NAME.test(segment) || SECRET_EXTENSION.test(segment));
}

function pathList(raw: unknown, pos: SourcePos): { readonly files?: readonly string[]; readonly diagnostics: readonly Diagnostic[] } {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { diagnostics: [problem(pos, "`example.files` must be a non-empty list of relative paths.", "List every file the example publishes, relative to its folder.")] };
  }
  const files: string[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const [index, entry] of raw.entries()) {
    if (typeof entry !== "string" || entry.trim() === "") {
      diagnostics.push(problem(pos, `\`example.files[${index}]\` must be a non-empty string.`));
      continue;
    }
    const path = entry.trim();
    const reason = sitePathProblem(path);
    if (reason !== undefined) {
      diagnostics.push(problem(pos, `The example file "${path}" is not a scoped relative path: ${reason}.`, "Use a path inside the example folder, with no leading `/`, backslash, or `..`."));
      continue;
    }
    if (files.includes(path)) {
      diagnostics.push(problem(pos, `The example file "${path}" is listed more than once.`));
      continue;
    }
    files.push(path);
  }
  return { files, diagnostics };
}

function dependenciesOf(raw: unknown, pos: SourcePos): { readonly dependencies?: Readonly<Record<string, string>>; readonly diagnostics: readonly Diagnostic[] } {
  if (raw === undefined) return { dependencies: {}, diagnostics: [] };
  if (!isRecord(raw)) {
    return { diagnostics: [problem(pos, "`example.dependencies` must be a mapping of package names to exact versions.", "Write `dependencies: { react: \"19.0.0\" }`.")] };
  }
  const dependencies: Record<string, string> = {};
  const diagnostics: Diagnostic[] = [];
  for (const name of Object.keys(raw).sort()) {
    const version = raw[name];
    if (!PACKAGE.test(name)) {
      diagnostics.push(problem(pos, `\`example.dependencies\` names "${name}", which is not a package name.`));
      continue;
    }
    if (typeof version !== "string" || !LOCKED_VERSION.test(version)) {
      diagnostics.push(problem(pos, `\`example.dependencies.${name}\` must be an exact version such as "19.0.0", not a range.`, "The lock records exact versions; a normal build never resolves one."));
      continue;
    }
    dependencies[name] = version;
  }
  return { dependencies, diagnostics };
}

function runnerOf(raw: unknown, pos: SourcePos): { readonly runner?: ExampleDeclaration["runner"]; readonly diagnostics: readonly Diagnostic[] } {
  if (!isRecord(raw)) {
    return { diagnostics: [problem(pos, "`example.runner` must name a command and its approved sandbox profile.", "Write `runner: { command: node, args: [main.ts], profile: { ... } }`.")] };
  }
  const diagnostics: Diagnostic[] = [];
  if (typeof raw.command !== "string" || raw.command.trim() === "") {
    diagnostics.push(problem(pos, "`example.runner.command` must be a non-empty executable name."));
  }
  const args: string[] = [];
  if (raw.args !== undefined) {
    if (!Array.isArray(raw.args) || raw.args.some((arg) => typeof arg !== "string")) {
      diagnostics.push(problem(pos, "`example.runner.args` must be a list of strings."));
    } else {
      args.push(...(raw.args as string[]));
    }
  }
  let env: Record<string, string> | undefined;
  if (raw.env !== undefined) {
    if (!isRecord(raw.env) || Object.values(raw.env).some((value) => typeof value !== "string")) {
      diagnostics.push(problem(pos, "`example.runner.env` must map names to strings."));
    } else {
      env = sortedRecord(raw.env as Record<string, string>) as Record<string, string>;
    }
  }
  const profile = raw.profile === undefined ? undefined : parseSandboxProfile(raw.profile);
  if (profile === undefined) {
    diagnostics.push(problem(pos, "`example.runner.profile` must be a version 1 sandbox profile.", "Copy the profile from a site that already runs examples, or write one from the sandbox schema."));
  } else if (profile.problems.length > 0 || profile.profile === undefined) {
    for (const finding of profile.problems) {
      diagnostics.push(problem(pos, `The example's sandbox profile is invalid at ${finding.path || "/"}: ${finding.message}`));
    }
  }
  if (diagnostics.length > 0) return { diagnostics };
  return {
    runner: {
      command: (raw.command as string).trim(),
      args,
      profile: profile!.profile!,
      ...(env === undefined ? {} : { env }),
    },
    diagnostics,
  };
}

/** Parses and validates one declaration. Files are read only after the shape is valid. */
export async function parseExampleDeclaration(options: ParseExampleOptions): Promise<ParsedExample> {
  const { raw, sourceDir, pos } = options;
  if (!isRecord(raw)) {
    return { diagnostics: [problem(pos, "`example` must be a version 1 declaration object.", "Write `example: { version: 1, name: …, entry: …, files: […], … }`.")] };
  }
  const diagnostics: Diagnostic[] = [];
  if (raw.version !== 1) {
    diagnostics.push(problem(pos, "`example.version` must be 1.", "An example declaration is versioned; this engine reads version 1."));
    return { diagnostics };
  }
  const name = typeof raw.name === "string" && NAME.test(raw.name) ? raw.name : undefined;
  if (name === undefined) {
    diagnostics.push(problem(pos, "`example.name` must be lowercase letters, digits, and hyphens, starting with a letter or digit.", "The name is the example's stable folder and URL segment."));
  }
  const dir = raw.dir === undefined ? (name === undefined ? undefined : exampleDirOf(name)) : typeof raw.dir === "string" ? raw.dir.trim() : undefined;
  if (dir === undefined) {
    diagnostics.push(problem(pos, "`example.dir` must be a relative folder.", "It defaults to `_examples/<name>`."));
  } else {
    const reason = sitePathProblem(dir);
    if (reason !== undefined) diagnostics.push(problem(pos, `The example folder "${dir}" is not a scoped relative path: ${reason}.`, "Keep the folder inside the site source."));
  }
  const language = typeof raw.language === "string" && raw.language.trim() !== "" ? raw.language.trim() : undefined;
  if (language === undefined) diagnostics.push(problem(pos, "`example.language` must be a non-empty language name."));
  const entry = typeof raw.entry === "string" ? raw.entry.trim() : undefined;
  if (entry === undefined || entry === "") {
    diagnostics.push(problem(pos, "`example.entry` must name the file a runner starts."));
  } else {
    const reason = sitePathProblem(entry);
    if (reason !== undefined) diagnostics.push(problem(pos, `The example entry "${entry}" is not a scoped relative path: ${reason}.`));
  }
  const paths = pathList(raw.files, pos);
  diagnostics.push(...paths.diagnostics);
  if (entry !== undefined && paths.files !== undefined && !paths.files.includes(entry)) {
    diagnostics.push(problem(pos, `The example entry "${entry}" is not in \`example.files\`.`, "List the entry too, so it is published and run from the locked set."));
  }
  const dependencies = dependenciesOf(raw.dependencies, pos);
  diagnostics.push(...dependencies.diagnostics);
  const runtime =
    typeof raw.runtime === "string" && RUNTIME.test(raw.runtime)
      ? { name: RUNTIME.exec(raw.runtime)![1]!, version: RUNTIME.exec(raw.runtime)![2]! }
      : undefined;
  if (runtime === undefined) {
    diagnostics.push(problem(pos, "`example.runtime` must pin one runtime, as `name@x.y.z`.", "A normal build never resolves or downloads a runtime."));
  }
  const fallback = typeof raw.fallback === "string" && raw.fallback.trim() !== "" ? raw.fallback.trim() : undefined;
  if (fallback === undefined) {
    diagnostics.push(problem(pos, "`example.fallback` must be a short explanation shown without JavaScript.", "The static listing and this text are the no-script fallback."));
  }
  let embeds: ExampleProvider[] = [];
  if (raw.embeds !== undefined) {
    if (!Array.isArray(raw.embeds) || raw.embeds.some((provider) => !EXAMPLE_PROVIDERS.includes(provider as ExampleProvider))) {
      diagnostics.push(problem(pos, "`example.embeds` must list `stackblitz`, `codesandbox`, or both.", "A provider is active only when the page opts into it here."));
    } else {
      embeds = EXAMPLE_PROVIDERS.filter((provider) => (raw.embeds as unknown[]).includes(provider));
    }
  }
  const runner = runnerOf(raw.runner, pos);
  diagnostics.push(...runner.diagnostics);
  if (
    diagnostics.length > 0 ||
    name === undefined || dir === undefined || language === undefined || entry === undefined ||
    paths.files === undefined || dependencies.dependencies === undefined ||
    runtime === undefined || fallback === undefined || runner.runner === undefined
  ) {
    return { diagnostics };
  }

  const declaration: ExampleDeclaration = {
    version: 1,
    name,
    dir,
    entry,
    language,
    files: [...paths.files].sort(),
    dependencies: dependencies.dependencies,
    runtime,
    runner: runner.runner,
    fallback,
    embeds,
  };
  const read = await readExampleFiles(sourceDir, declaration, pos);
  diagnostics.push(...read.diagnostics);
  if (read.files === undefined) return { diagnostics };
  if (!safeExamplePath(declaration.entry)) {
    diagnostics.push(problem(pos, `The example entry "${declaration.entry}" names a credential, not example source.`, "Rename the file so the payload carries no credential."));
  }
  for (const path of declaration.files) {
    if (!safeExamplePath(path)) {
      diagnostics.push(problem(pos, `The example file "${path}" is hidden or names a credential, not example source.`, "Remove it from `files`; a payload never carries a hidden or credential file."));
    }
  }
  return { declaration, files: read.files, diagnostics };
}

/** The entries every provider payload carries: the files and pinned versions, in stable order. */
function payloadBase(declaration: ExampleDeclaration, files: readonly ExampleFile[]): Pick<ExampleEmbed, "version" | "files" | "dependencies" | "runtime"> {
  const fileMap: Record<string, string> = {};
  for (const file of files) fileMap[file.path] = file.code;
  return {
    version: 1,
    files: fileMap,
    dependencies: sortedRecord(declaration.dependencies),
    runtime: declaration.runtime,
  };
}

/** The StackBlitz payload: a form post to `/run`, with one flattened field per file and dependency. */
export function stackblitzEmbed(declaration: ExampleDeclaration, files: readonly ExampleFile[]): ExampleEmbed {
  const base = payloadBase(declaration, files);
  const fields: Record<string, string> = {};
  for (const [path, code] of Object.entries(base.files)) fields[`project[files][${path}]`] = code;
  for (const [name, version] of Object.entries(base.dependencies)) fields[`project[dependencies][${name}]`] = version;
  fields["project[template]"] = "node";
  fields["project[title]"] = declaration.name;
  fields["project[description]"] = declaration.fallback;
  const active = declaration.embeds.includes("stackblitz");
  return {
    ...base,
    provider: "stackblitz",
    active,
    action: "https://stackblitz.com/run",
    method: "POST",
    fields,
    ...(active ? { url: "https://stackblitz.com/run" } : {}),
  };
}

/** The CodeSandbox payload: the same snapshot, with a deflate-encoded `parameters` value for the define API. */
export function codesandboxEmbed(declaration: ExampleDeclaration, files: readonly ExampleFile[]): ExampleEmbed {
  const base = payloadBase(declaration, files);
  const project = {
    files: Object.fromEntries(Object.entries(base.files).map(([path, code]) => [path, { content: code }])),
    dependencies: base.dependencies,
    template: "node",
    title: declaration.name,
    description: declaration.fallback,
  };
  const parameters = deflateSync(Buffer.from(JSON.stringify(project), "utf8")).toString("base64url");
  const active = declaration.embeds.includes("codesandbox");
  const action = "https://codesandbox.io/api/v1/sandboxes/define";
  return {
    ...base,
    provider: "codesandbox",
    active,
    action,
    method: "GET",
    parameters,
    ...(active ? { url: `${action}?parameters=${parameters}` } : {}),
  };
}

/** Every provider payload for a declaration, in provider order. Inactive payloads are generated but never loaded. */
export function embedsOf(declaration: ExampleDeclaration, files: readonly ExampleFile[]): readonly ExampleEmbed[] {
  return [stackblitzEmbed(declaration, files), codesandboxEmbed(declaration, files)];
}

/** Escapes text for an HTML listing, so code is displayed instead of executed. */
export function escapeExampleHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * The static fallback: an explanation and every file's code in a semantic figure, with no script, iframe, provider,
 * or style. It needs nothing but HTML, so a reader without JavaScript still gets the whole example.
 */
export function fallbackHtml(name: string, explanation: string, files: readonly ExampleFile[]): string {
  const listings = files
    .map((file) => `<pre><code class="language-${escapeExampleHtml(file.language)}" data-example-file="${escapeExampleHtml(file.path)}">${escapeExampleHtml(file.code)}</code></pre>`)
    .join("\n");
  return [
    `<figure class="mizzen-example" data-example-name="${escapeExampleHtml(name)}">`,
    `<figcaption>${escapeExampleHtml(name)}</figcaption>`,
    `<p>${escapeExampleHtml(explanation)}</p>`,
    listings,
    "</figure>",
  ].filter((line) => line !== "").join("\n");
}

/** The state a build can vouch for: no active provider and no run yet is `unsupported`. */
export function builtState(activeProviders: number, receiptStatus?: "failed"): ExampleState {
  if (receiptStatus === "failed") return "failed";
  return activeProviders > 0 ? "ready" : UNSUPPORTED_STATE;
}

/** What {@link buildInteractiveExample} needs: the untrusted declaration and the page it sits on. */
export interface BuildExampleOptions extends ParseExampleOptions {
  /** The site `base`, which every published URL includes. */
  readonly base: string;
  /** The lock the build read, or absent when the file does not exist. */
  readonly lock?: InteractiveLock;
  /** A malformed lock's one problem, reported at the page that declared the example. */
  readonly lockProblem?: string;
}

/**
 * Builds the public renderer payload for one declaration. A declaration that fails validation yields no payload;
 * every problem is a positioned diagnostic. Nothing here runs the example or reaches a provider.
 */
export async function buildInteractiveExample(
  options: BuildExampleOptions,
): Promise<{ readonly example?: InteractiveExample; readonly declaration?: ExampleDeclaration; readonly diagnostics: readonly Diagnostic[] }> {
  const parsed = await parseExampleDeclaration(options);
  if (parsed.declaration === undefined || parsed.files === undefined || parsed.diagnostics.some(({ severity }) => severity === "error")) {
    return { ...(parsed.declaration === undefined ? {} : { declaration: parsed.declaration }), diagnostics: parsed.diagnostics };
  }
  const { declaration } = parsed;
  const files = assetsOf(options.base, declaration, parsed.files);
  const assets = exampleAssetsOf(options.base, declaration, parsed.files);
  const diagnostics = [...parsed.diagnostics];
  const expected = interactiveLockEntry(declaration, parsed.files);
  const entry = options.lock?.examples[declaration.name];
  const mismatch = options.lockProblem ??
    (entry === undefined ? "no lock records it" : lockMismatch(entry, expected));
  if (mismatch !== undefined) {
    diagnostics.push({
      id: "example.unlocked",
      severity: "error",
      message: `The example "${declaration.name}" is not locked: ${mismatch}.`,
      pos: options.pos,
      help: `Run \`mizzen examples embeds lock\` to record its runtime, dependencies, and file digests.`,
    });
  }
  const receipt = entry !== undefined && mismatch === undefined ? entry.receipt : undefined;
  const runError = entry !== undefined && mismatch === undefined ? entry.error : undefined;
  if (runError !== undefined) {
    diagnostics.push({
      id: "example.run-failed",
      severity: "warning",
      message: `The last run of the example "${declaration.name}" failed: ${runError.message}`,
      pos: runError.pos,
      help: "Fix the entry and run `mizzen examples embeds run`, or remove the recorded receipt.",
    });
  }
  const active = declaration.embeds.length;
  const example: InteractiveExample = {
    version: 1,
    name: declaration.name,
    language: declaration.language,
    entry: declaration.entry,
    state: builtState(active, receipt === undefined || receipt.status === "ok" ? undefined : "failed"),
    states: EXAMPLE_STATES,
    runtime: declaration.runtime,
    dependencies: declaration.dependencies,
    files,
    assets,
    embeds: embedsOf(declaration, parsed.files),
    fallback: {
      explanation: declaration.fallback,
      files: files.map((file) => ({ path: file.path, language: file.language, code: file.code })),
      html: fallbackHtml(declaration.name, declaration.fallback, parsed.files),
    },
    frame: { title: `${declaration.name} example`, tabIndex: 0, allow: "fullscreen" },
    source: options.pos,
    ...(receipt === undefined ? {} : { receipt }),
    ...(runError === undefined ? {} : { error: runError }),
  };
  return { example, declaration, diagnostics };
}

/** One declared example found by scanning a site, for the explicit lock and run steps. */
export interface CollectedExample {
  readonly declaration: ExampleDeclaration;
  readonly files: readonly ExampleFile[];
  readonly file: string;
  readonly pos: SourcePos;
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Scans a site's pages for interactive example declarations. This is the explicit step's reader: it applies no
 * `defaults:` (a shortcut: a declaration supplied by `defaults` needs its page to name it before it is locked).
 */
export async function collectExamples(root: string): Promise<{ readonly sourceDir: string; readonly examples: readonly CollectedExample[]; readonly diagnostics: readonly Diagnostic[] }> {
  const loaded = loadConfig(root);
  const sourceDir = resolve(root, loaded.config.source);
  const files = await discover(sourceDir, { include: loaded.config.include, exclude: loaded.config.exclude });
  const examples: CollectedExample[] = [];
  const diagnostics: Diagnostic[] = [...loaded.diagnostics];
  for (const file of files) {
    if (file.kind !== "doc" || !/\.(md|markdown)$/i.test(file.path)) continue;
    const text = await readFile(join(sourceDir, file.path), "utf8");
    const frontMatter = parseFrontMatter(text, file.path);
    if (frontMatter.data.example === undefined) continue;
    diagnostics.push(...frontMatter.diagnostics);
    const pos = frontMatterKeySpan(text, file.path, "example") ?? {
      file: file.path, line: frontMatter.bodyLine, column: 1, endLine: frontMatter.bodyLine, endColumn: 1,
    };
    const parsed = await parseExampleDeclaration({ raw: frontMatter.data.example, file: file.path, text, sourceDir, pos });
    diagnostics.push(...parsed.diagnostics);
    if (parsed.declaration !== undefined && parsed.files !== undefined) {
      examples.push({ declaration: parsed.declaration, files: parsed.files, file: file.path, pos, diagnostics: parsed.diagnostics });
    }
  }
  return { sourceDir, examples, diagnostics };
}
