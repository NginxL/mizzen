import type { Diagnostic } from "./diagnostic.ts";
import type { Page, Site } from "./content.ts";

/** One file an output writes. */
export interface OutputFile {
  /** Path relative to the output folder, using `/`. */
  readonly path: string;
  /** The file's bytes: text is UTF-8 with LF line endings. */
  readonly contents: string | Uint8Array;
}

/** What a build tells an output about itself, for an output that reads files or does work of its own. */
export interface OutputBuild {
  /** Absolute path of the site root: the folder that holds `mizzen.yml`. */
  readonly root: string;
  /** Worker threads the build may use, as `--workers` set them; `1` means work in this process. */
  readonly workers: number;
  /** Absolute folder an output may keep reusable results in, or absent when the build does not cache. */
  readonly cacheDir?: string;
  /** Absolute path of the theme folder; absent where an output is run without a build. */
  readonly themeRoot?: string;
  /** What the theme's `social.resolve` returned for this build; absent when the theme has no `social` hook. */
  readonly themeSocial?: OutputThemeSocial;
}

/** A theme's social hook after the engine validated it and called `resolve` once for the build. */
export interface OutputThemeSocial {
  /** The folder of templates, relative to the theme root, as `ThemeSocial.templates` named it (default `social`). */
  readonly templates: string;
  /** Validated token values by name. */
  readonly tokens: Readonly<Record<string, string>>;
  /** Font files relative to the theme root, in the theme's order. */
  readonly fonts: readonly string[];
}

/** What the engine hands an output besides the site model. */
export interface OutputContext {
  /** Renders a page to a complete HTML document through the theme. */
  renderPage(page: Page): Promise<string>;
  /** The build's own facts; absent where an output is run without a build, as in a unit test. */
  readonly build?: OutputBuild;
  /** Reports a diagnostic; an output never throws for a problem in the content. */
  report(diagnostic: Diagnostic): void;
}

/** A unit that turns the site model into files (`packages/engine/src/outputs/<name>.ts` exports one). */
export interface Output {
  /** The output's name, equal to its file name; the config's `outputs` map switches it off by this name. */
  readonly name: string;
  /** Produces the files, in a deterministic order. */
  run(site: Site, ctx: OutputContext): Promise<readonly OutputFile[]>;
}

/** Where a deploy manifest publishes: a public build or a preview of one. */
export type DeployEnvironment = "production" | "preview";

/** Who may read a deployment: everyone, a preview's readers, or an audience the host authenticates. */
export type DeployVisibility = "public" | "private" | "preview";

/** One file a manifest publishes, identified by its digest instead of its bytes. */
export interface DeployFile {
  /** Path relative to the output folder, with `/` separators. */
  readonly path: string;
  /** SHA-256 of the file's bytes, as 64 lowercase hex characters. */
  readonly sha256: string;
}

/** One redirect a host publishes. */
export interface DeployRedirect {
  /** Path the request arrives at, including `basePath` when the host expects public paths. */
  readonly from: string;
  /** Path or absolute URL the host sends the reader to. */
  readonly to: string;
  /** HTTP status of the redirect. */
  readonly status: 301 | 302 | 307 | 308;
}

/** One response header a host publishes. */
export interface DeployHeader {
  readonly name: string;
  readonly value: string;
}

/** Headers for every path matching `path`, in the host's own pattern syntax. */
export interface DeployHeaderRule {
  readonly path: string;
  readonly headers: readonly DeployHeader[];
}

/**
 * The versioned input a host deploy consumes: what a verified build publishes and where it belongs. The build hash
 * names the whole output; each file digest makes one file checkable without the folder.
 */
export interface DeployManifest {
  /** The format version; a consumer reads only the version it names. */
  readonly version: 1;
  /** Path the site publishes under, starting with `/`, without a trailing slash; `""` at a domain root. */
  readonly basePath: string;
  /** SHA-256 of the whole build, as `.mizzen/manifest.json` records it. */
  readonly buildHash: string;
  /** The commit the build came from, when the consumer knows it. */
  readonly commit?: string;
  /** Every published file, sorted by path. */
  readonly files: readonly DeployFile[];
  /** Redirects the host publishes, in the order the manifest names them. */
  readonly redirects: readonly DeployRedirect[];
  /** Header rules the host publishes, in the order the manifest names them. */
  readonly headers: readonly DeployHeaderRule[];
  /** Who may read the deployment. */
  readonly visibility: DeployVisibility;
  /** Whether this is the public build or a preview. */
  readonly environment: DeployEnvironment;
}

/** One reason a manifest or a deployment cannot proceed, with a stable `deploy.*` code. */
export interface DeployProblem {
  readonly code: string;
  readonly message: string;
  /** The file or path the problem is about, when it names one. */
  readonly path?: string;
}

/** A manifest read from JSON, or every reason it is not one. */
export interface DeployManifestResult {
  readonly manifest?: DeployManifest;
  readonly problems: readonly DeployProblem[];
}

/** The fingerprint a preflight checks a manifest against: the hash and file digests of the built output folder. */
export interface DeployEvidence {
  /** SHA-256 of the whole build, as `fingerprint` computed it. */
  readonly hash: string;
  /** SHA-256 of each published file, keyed by path relative to the output folder. */
  readonly files: Readonly<Record<string, string>>;
}

/** Whether a manifest may be deployed, and every reason it may not. */
export interface DeployPreflight {
  readonly ok: boolean;
  readonly problems: readonly DeployProblem[];
}

/** One lifecycle step a consumer-host adapter performs. */
export type DeployOperation = "create" | "update" | "verify" | "rollback" | "delete";

/** The state a receipt records after one lifecycle step. */
export type DeployStatus = "created" | "updated" | "verified" | "failed" | "rolled-back" | "deleted";

/** Explicit host settings: which project, which environment, and which alias a deployment belongs to. */
export interface DeployTarget {
  /** The host's project or site name. */
  readonly project?: string;
  /** The environment the host publishes to. */
  readonly target?: DeployEnvironment;
  /** A custom domain or alias the host binds to this deployment. */
  readonly alias?: string;
  /** A repository the host deploys from, as `owner/name`. */
  readonly repository?: string;
  /** The branch or ref the host deploys. */
  readonly branch?: string;
}

/** A person or service that approved one operation on one snapshot. */
export interface DeployApproval {
  /** Who approved it, as the consumer's own identity records them. */
  readonly approvedBy: string;
  /** The one operation the approval covers. */
  readonly operation: DeployOperation;
  /** The preview the approval names. */
  readonly preview: string;
  /** The build hash the approval names: an approval never covers a different snapshot. */
  readonly buildHash: string;
}

/** A host-returned preview, bound to the build and task that produced it. */
export interface DeployPreviewRef {
  /** The host's deployment id. */
  readonly id: string;
  /** The adapter that published it. */
  readonly host: string;
  /** The build hash the host published. */
  readonly buildHash: string;
  /** The commit the build came from. */
  readonly commit: string;
  /** The task that asked for the deployment. */
  readonly task: string;
  /** The URL the host returned. Never guessed from the preview's name. */
  readonly url: string;
  /** Whether a verify step has passed for this URL and build. */
  readonly verified: boolean;
}

/** What one lifecycle step left behind. */
export interface DeployReceipt {
  /** The receipt format version. */
  readonly version: 1;
  readonly operation: DeployOperation;
  /** The adapter's name. */
  readonly host: string;
  /** The preview id the operation addressed, or the host's id for a create; absent when neither named one. */
  readonly preview?: string;
  readonly status: DeployStatus;
  /** The URL the host returned, or `null` when it returned none. */
  readonly url: string | null;
  /** The commit the build came from. */
  readonly commit: string;
  /** The build hash the operation addressed. */
  readonly buildHash: string;
  /** The task that asked for the operation. */
  readonly task: string;
  /** True only after a verify step passed for this URL and build. */
  readonly verified: boolean;
  /** True when repeating the same operation may succeed. */
  readonly retryable: boolean;
  /** The build hash a rollback returned to, when the operation was a rollback. */
  readonly previousBuildHash?: string;
  /** Why the step failed, or every reason it was refused. */
  readonly problems: readonly DeployProblem[];
}

/** One file as a host publishes it: the output path and the public path the reader requests. */
export interface DeployHostPlanFile {
  readonly path: string;
  readonly publicPath: string;
  readonly sha256: string;
}

/** A host-specific translation of a manifest: what to upload, where it lands, and the host's own settings. */
export interface DeployHostPlan {
  /** The adapter's name. */
  readonly host: string;
  /** The public URL when the host's address is knowable from the settings; absent when only the host can say it. */
  readonly url?: string;
  /** The path the site publishes under. */
  readonly basePath: string;
  readonly files: readonly DeployHostPlanFile[];
  readonly redirects: readonly DeployRedirect[];
  readonly headers: readonly DeployHeaderRule[];
  /** Host settings such as project, target, alias, repository, or branch. */
  readonly settings: Readonly<Record<string, string>>;
}

/** What a host adapter returns from one call. */
export interface DeployHostResult {
  readonly ok: boolean;
  /** The URL the host explicitly returned; absent when the host returned none. */
  readonly url?: string;
  /** The host's deployment id. */
  readonly id?: string;
  /** A human-readable failure the receipt carries after redaction. */
  readonly message?: string;
  /** Whether repeating the call may succeed. Defaults to true for a failure. */
  readonly retryable?: boolean;
  /** Structured failures a host adapter reports. */
  readonly problems?: readonly DeployProblem[];
}

/** What a host adapter receives: the plan, the resolved credential, and the operation's context. */
export interface DeployHostCall {
  readonly plan: DeployHostPlan;
  /** The credential read from the authorized runtime environment. Never written to a receipt or a plan. */
  readonly credential: string;
  readonly operation: DeployOperation;
  readonly preview?: string;
  readonly previous?: DeployPreviewRef;
}

/** A consumer-host adapter: maps a manifest and performs exactly the five lifecycle steps. */
export interface DeployHostAdapter {
  /** The adapter's name, as receipts record it. */
  readonly name: string;
  /** The adapter contract version. */
  readonly version: 1;
  /** The environment variable the credential is read from. */
  readonly credentialEnv: string;
  /** The operations this host can perform. */
  readonly operations: readonly DeployOperation[];
  /** Translates the manifest into the host's own publication plan. */
  plan(manifest: DeployManifest, target?: DeployTarget): DeployHostPlan;
  create(call: DeployHostCall): Promise<DeployHostResult>;
  update(call: DeployHostCall): Promise<DeployHostResult>;
  verify(call: DeployHostCall): Promise<DeployHostResult>;
  rollback(call: DeployHostCall): Promise<DeployHostResult>;
  delete(call: DeployHostCall): Promise<DeployHostResult>;
}

/** One explicit lifecycle request. */
export interface DeployRequest {
  readonly operation: DeployOperation;
  readonly manifest: DeployManifest;
  /** The task that asked for this operation. */
  readonly task: string;
  /** The commit the build came from. */
  readonly commit: string;
  /** The fingerprint the manifest is checked against. */
  readonly evidence: DeployEvidence;
  /** The preview the operation addresses, from an earlier receipt. */
  readonly previous?: DeployPreviewRef;
  /** The host's project, target, and alias settings. */
  readonly target?: DeployTarget;
  /** The build hash the operation is allowed to address, for rollback and delete. */
  readonly expectedBuildHash?: string;
  /** The approval that permits a rollback or a delete. */
  readonly approval?: DeployApproval;
}

/** The runtime a lifecycle step may read: only the explicit environment and nothing else. */
export interface DeployRuntime {
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** The receipt of one lifecycle step and, when the host returned one, the preview it names. */
export interface DeployOutcome {
  readonly receipt: DeployReceipt;
  readonly preview?: DeployPreviewRef;
}

/** The build-bound preview a diff or a report may use: a URL only when verification passed. */
export interface PreviewSnapshot {
  /** The preview id, when the host or the request named one. */
  readonly preview?: string;
  /** The adapter that published it. */
  readonly host: string;
  /** The receipt's URL, but only after verification; `null` while verification is missing or failed. */
  readonly url: string | null;
  /** True only when the receipt records a passed verification. */
  readonly verified: boolean;
  /** The build hash the URL serves. */
  readonly buildHash: string;
  /** The commit the build came from. */
  readonly commit: string;
  /** The task that asked for the deployment. */
  readonly task: string;
  /** The receipt's status. */
  readonly status: DeployStatus;
}

/** How much of the documentation the preview build covers. */
export interface PreviewCoverage {
  /** Doc pages in the build. */
  readonly pages: number;
  /** Doc pages the preview could render. */
  readonly covered: number;
}

/** What a pull-request comment says about one preview build. */
export interface PreviewCommentInput {
  /** The receipt that published the build. */
  readonly receipt: DeployReceipt;
  /** Page URLs the build changed, in the consumer's order; duplicates are removed. */
  readonly changedPages: readonly string[];
  /** The same build's coverage. */
  readonly coverage: PreviewCoverage;
  /** Checks that failed in the same build. */
  readonly failedChecks: readonly string[];
}

/** One stable comment payload an authorized consumer creates or updates in place. */
export interface PreviewComment {
  /** The hidden marker that finds the comment to update. */
  readonly marker: string;
  /** The Markdown body. Identical input gives an identical body. */
  readonly body: string;
  /** SHA-256 of the body, so a consumer updates only when it differs. */
  readonly hash: string;
}

/** A format an offline export writes. */
export type OfflineExportFormat = "pdf" | "html";

/** The selection an offline export is pinned to, so two runs with the same scope produce the same artifact. */
export interface OfflineExportScope {
  /** Audiences the export may contain; empty is the public default. */
  readonly audience: readonly string[];
  /** The page language the export contains. */
  readonly locale: string;
  /** The engine version that wrote the export. */
  readonly version: string;
  /** The formats the export writes. */
  readonly formats: readonly OfflineExportFormat[];
  /** The reference date the build used, from `--as-of`; absent when the build used no reference date. */
  readonly asOf?: string;
}

/** The document metadata a reader sees, derived from site metadata and never from the clock or a local path. */
export interface OfflineExportMetadata {
  /** The document title: the site title. */
  readonly title: string;
  /** The document language, a BCP 47 tag. */
  readonly lang: string;
  /** The engine version that wrote the export. */
  readonly version: string;
  /** The site description, when it has one. */
  readonly description?: string;
}

/** One page the export contains, in reading order. */
export interface OfflineExportPage {
  /** The page's output URL, including `base`. */
  readonly url: string;
  /** The source file relative to the site root, with `/` separators. */
  readonly source: string;
  readonly title: string;
  /** The page language, a BCP 47 tag. */
  readonly lang: string;
  /** SHA-256 of the page's Markdown, which pins the content the export was built from. */
  readonly hash: string;
}

/** The snapshot-bound manifest of one offline export: what it contains and the hashes that identify it. */
export interface OfflineExportManifest {
  readonly version: 1;
  readonly scope: OfflineExportScope;
  readonly metadata: OfflineExportMetadata;
  /** Every page, in the declared reading order. */
  readonly pages: readonly OfflineExportPage[];
  /** The document outline: each page, then its listed headings, in reading order. */
  readonly bookmarks: readonly OfflineExportBookmark[];
  /** Every local asset the export contains, sorted by source path. */
  readonly assets: readonly OfflineExportAsset[];
  /** Every local font the export contains, sorted by source path. */
  readonly fonts: readonly OfflineExportFont[];
  /** SHA-256 of the manifest without this field. */
  readonly snapshot: string;
}

/** One local file the export embeds, pinned by its digest and carrying its license when one is recorded. */
export interface OfflineExportAsset {
  /** The source path relative to the site root, with `/` separators. */
  readonly path: string;
  /** The path inside the bundle, derived from the digest and the file name. */
  readonly bundlePath: string;
  /** SHA-256 of the file's bytes, as 64 lowercase hex characters. */
  readonly sha256: string;
  readonly bytes: number;
  /** The recorded license, from the `<path>.license` sidecar; absent when none is recorded. */
  readonly license?: string;
}

/** A font the export embeds: an asset with the family it declares. */
export interface OfflineExportFont extends OfflineExportAsset {
  readonly family: string;
}

/** One file an export wrote, pinned by its digest. */
export interface OfflineExportDocument {
  /** Path relative to the bundle folder, with `/` separators. */
  readonly path: string;
  /** SHA-256 of the file's bytes, as 64 lowercase hex characters. */
  readonly sha256: string;
  readonly bytes: number;
}

/** The PDF's receipt: the verified HTML it came from and the renderer that repeated it. */
export interface OfflineExportPdf extends OfflineExportDocument {
  /** The renderer identity; the same HTML and renderer give the same bytes. */
  readonly renderer: string;
  /** The verified print document this PDF was rendered from. */
  readonly html: OfflineExportDocument;
}

/** What one export wrote, so a repeat can verify the same files without reading the bundle. */
export interface OfflineExportReceipt {
  readonly version: 1;
  /** The manifest snapshot the export wrote. */
  readonly manifest: string;
  /** The print document every format shares. */
  readonly print: OfflineExportDocument;
  /** The PDF and the exact HTML digest it was rendered from; absent when the export asked for HTML only. */
  readonly pdf?: OfflineExportPdf;
  /** True only when every requested file was produced; a partial export never writes a receipt. */
  readonly complete: boolean;
  /** Every reason the export could not produce a complete artifact, with its `export.*` code. */
  readonly problems: readonly OfflineExportProblem[];
}

/** One reason an export cannot be completed, with a stable `export.*` code. */
export interface OfflineExportProblem {
  readonly code: string;
  readonly message: string;
  /** The page or asset the problem is about, when it names one. */
  readonly path?: string;
}

/** One entry of the document outline a PDF or a table of contents prints. */
export interface OfflineExportBookmark {
  /** 0 for a page, 1 for a top-level heading, and deeper for a nested one. */
  readonly level: number;
  readonly title: string;
  /** The page the bookmark points into. */
  readonly url: string;
  /** The anchor inside the print document: a page section id or a heading id. */
  readonly anchor: string;
}
