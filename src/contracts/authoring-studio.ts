/**
 * Local authoring studio: one versioned session that lists what the policy permits, reads a block by its exact
 * source span, saves a span-preserving edit, validates front matter and assets, detects an external change, and
 * builds a local preview with a page diff.
 *
 * Everything is data and every function is local: the studio never starts a network listener, opens a pull request,
 * merges, or deploys. `src/authoring/studio.ts` is the implementation; this module is the public contract.
 */
import type { AccessDecision, AccessGrant, AccessPolicy, AgentIdentity } from "./permissions.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { PageKind, FrontMatter } from "./content.ts";
import type { SourcePos } from "./source.ts";

/** The studio contract version this engine writes and reads. */
export type StudioVersion = 1;

/** The only address the studio is allowed to bind when a caller starts one; it is never started by default. */
export interface StudioListener {
  readonly host: "127.0.0.1";
  /** The loopback port; `0` asks the operating system for a free one. */
  readonly port: number;
  /** False means no listener was opened; the studio is a library and a local process. */
  readonly exposed: false;
}

/** The hashes of every file the session may read, at the moment it started. */
export interface StudioSnapshot {
  /** SHA-256 over the sorted path and hash pairs. */
  readonly id: string;
  /** SHA-256 of each file, keyed by path relative to the site root. */
  readonly files: Readonly<Record<string, string>>;
}

/** Everything {@link startStudioSession} needs. */
export interface StudioStartOptions {
  /** The site root: the folder that holds `mizzen.yml`. */
  readonly root: string;
  /** The agent that owns the session; every read and save is attributed to it. */
  readonly identity: AgentIdentity;
  /** The access policy that decides every operation. */
  readonly policy: AccessPolicy;
  /** The prompt the session started with; recorded and never part of its id. */
  readonly prompt?: string;
  /** Approvals the caller already holds, checked on every write and publish proposal. */
  readonly approvals?: readonly AccessGrant[];
  /** The port a future loopback listener would use; `0` by default. No listener is opened here. */
  readonly port?: number;
  /** The theme root a preview builds with. Default: `<root>/theme`. */
  readonly themeRoot?: string;
  /** The output folder a preview writes to. Default: `<root>/.mizzen/studio/preview`. */
  readonly out?: string;
  /** The layout a preview uses for a page that names none. Default: `doc`. */
  readonly defaultLayout?: string;
}

/** One started authoring session. It is plain data: another call takes it as its first argument. */
export interface StudioSession {
  readonly version: StudioVersion;
  /** A stable id derived from the identity and root. */
  readonly id: string;
  /** The resolved site root. */
  readonly root: string;
  readonly identity: AgentIdentity;
  readonly policy: AccessPolicy;
  readonly snapshot: StudioSnapshot;
  /** The original text of every authorized page, so a later preview can diff the session. */
  readonly baseline: Readonly<Record<string, string>>;
  readonly listener: StudioListener;
  readonly approvals: readonly AccessGrant[];
  readonly themeRoot: string;
  readonly out: string;
  readonly defaultLayout: string;
}

/** One block the studio can name: its id, source file, and exact inclusive span. */
export interface StudioBlockRef {
  readonly id: string;
  readonly source: string;
  readonly span: SourcePos;
  readonly fingerprint: string;
}

/** One page the policy permits, with its stable URL and source path. */
export interface StudioPage {
  readonly url: string;
  readonly source: string;
  readonly title: string;
  readonly kind: PageKind;
  /** Collections this page was built from, in config order. */
  readonly collections: readonly string[];
  /** `draft` only when front matter sets `published: false`. */
  readonly state: "published" | "draft";
  readonly blocks: readonly StudioBlockRef[];
}

/** One collection whose source the policy permits. */
export interface StudioCollection {
  readonly name: string;
  /** The source as the config writes it. */
  readonly source: string;
  readonly records: number;
  /** URLs of the pages built from this collection's records. */
  readonly pages: readonly string[];
}

/** One asset file the policy permits. */
export interface StudioAsset {
  /** Path relative to the site root. */
  readonly path: string;
  readonly size: number;
  /** SHA-256 of the file's bytes. */
  readonly sha256: string;
}

/** Everything the policy lets one session list. Nothing outside the authorized paths appears. */
export interface StudioListing {
  readonly version: StudioVersion;
  /** The current snapshot, computed from every authorized file as it is now. */
  readonly snapshot: StudioSnapshot;
  readonly pages: readonly StudioPage[];
  readonly collections: readonly StudioCollection[];
  readonly assets: readonly StudioAsset[];
}

/** One block read request. */
export interface StudioBlockRequest {
  /** The page URL or source path. */
  readonly page: string;
  readonly block: string;
  /**
   * The fingerprint the caller last saw. When it differs from the block's current fingerprint, the read is
   * `stale`; when the block or page is gone, it is `removed`.
   */
  readonly expectedFingerprint?: string;
  /** The span the caller last saw. A span that moved marks the read `stale`. */
  readonly expectedSpan?: SourcePos;
}

/** The context an editor needs to change one block without reformatting the page. */
export interface StudioBlockContext {
  readonly version: StudioVersion;
  readonly session: string;
  readonly snapshot: string;
  readonly page: string;
  readonly source: string;
  readonly block: string;
  readonly span: SourcePos;
  readonly fingerprint: string;
  /** The exact current text of the block. */
  readonly markdown: string;
}

/** The result of one block read. `context` is absent when the block or page is gone. */
export interface StudioBlockRead {
  readonly version: StudioVersion;
  readonly snapshot: string;
  readonly status: "fresh" | "stale" | "removed";
  readonly reason?: string;
  readonly context?: StudioBlockContext;
}

/** A conflict with enough context to resolve it without losing either side. */
export interface StudioConflict {
  readonly kind: "external-change" | "removed";
  readonly source: string;
  /** The hash the caller expected, when it supplied one. */
  readonly expected?: string;
  /** The hash the file has now, when it still exists. */
  readonly actual?: string;
  readonly block?: string;
  readonly span?: SourcePos;
  /** The block's current text, so the caller can merge rather than overwrite. */
  readonly current?: string;
}

/** The receipt one successful save produces. */
export interface StudioReceipt {
  readonly version: StudioVersion;
  /** SHA-256 over the action, actor, path, both hashes, snapshot, and policy. */
  readonly id: string;
  readonly session: string;
  readonly actor: string;
  readonly action: "save-block" | "save-front-matter" | "add-asset";
  readonly path: string;
  readonly beforeHash: string;
  readonly afterHash: string;
  readonly snapshot: string;
  readonly policy: string;
}

/** One span-preserving block save. */
export interface StudioBlockEdit {
  readonly page: string;
  readonly block: string;
  /** The session snapshot the edit was planned under. */
  readonly snapshot: string;
  /** SHA-256 of the whole source file when the block was read. */
  readonly sourceHash: string;
  /** The exact block text the caller saw. */
  readonly expected: string;
  /** The text that replaces exactly the block span. */
  readonly replacement: string;
}

/** The result of one save. `changed` is false when nothing needed writing. */
export interface StudioSaveResult {
  readonly version: StudioVersion;
  readonly status: "saved" | "unchanged" | "stale" | "denied" | "invalid";
  readonly reason: string;
  readonly path?: string;
  readonly beforeHash?: string;
  readonly afterHash?: string;
  readonly receipt?: StudioReceipt;
  readonly conflict?: StudioConflict;
  readonly diagnostics?: readonly Diagnostic[];
  /** The block as it is now, when the save succeeded and the caller asked for a block. */
  readonly block?: StudioBlockContext;
}

/** One front matter field the schema declares. */
export interface StudioFrontMatterField {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
  readonly description?: string;
  readonly value?: unknown;
}

/** The front matter of one page, its declared fields, and positioned validation findings. */
export interface StudioFrontMatterRead {
  readonly version: StudioVersion;
  readonly snapshot: string;
  readonly page: string;
  readonly source: string;
  readonly sourceHash: string;
  readonly data: FrontMatter;
  readonly fields: readonly StudioFrontMatterField[];
  readonly diagnostics: readonly Diagnostic[];
}

/** One explicit front matter save. The body is kept byte for byte; only the YAML fence contents change. */
export interface StudioFrontMatterEdit {
  readonly page: string;
  readonly snapshot: string;
  readonly sourceHash: string;
  readonly values: Readonly<Record<string, unknown>>;
}

/** One asset addition. */
export interface StudioAssetEdit {
  /** Destination path relative to the site root, with `/` separators. */
  readonly path: string;
  readonly snapshot: string;
  /** The bytes to write, as a UTF-8 string or a byte array. */
  readonly content: string | Uint8Array;
  /** Replace an existing asset only when this is explicitly true. */
  readonly replace?: boolean;
}

/** The result of one asset addition. */
export interface StudioAssetResult {
  readonly version: StudioVersion;
  readonly status: "saved" | "denied" | "invalid";
  readonly reason: string;
  readonly path?: string;
  readonly sha256?: string;
  readonly size?: number;
  readonly replaced?: boolean;
  readonly receipt?: StudioReceipt;
}

/** One local preview of a page after a save. */
export interface StudioPreview {
  readonly version: StudioVersion;
  readonly snapshot: string;
  readonly page: string;
  readonly source: string;
  readonly url: string;
  /** The built HTML, when the build had no errors. */
  readonly html?: string;
  /** The page's Markdown as it is now. */
  readonly markdown: string;
  /** A unified diff between the session baseline and the current source. */
  readonly diff: string;
  readonly diagnostics: readonly Diagnostic[];
  readonly healthy: boolean;
}

/** One preview request. `previous` is returned unchanged when the new build has an error. */
export interface StudioPreviewRequest {
  readonly page: string;
  readonly previous?: StudioPreview;
}

/** The result of a preview build. A failed build returns the last healthy preview unchanged. */
export interface StudioPreviewResult {
  readonly version: StudioVersion;
  readonly status: "built" | "failed";
  readonly preview?: StudioPreview;
  readonly preserved?: StudioPreview;
  readonly diagnostics: readonly Diagnostic[];
}

/** One publish proposal request. It names the paths a person may publish later. */
export interface StudioPublishRequest {
  readonly paths?: readonly string[];
}

/** A proposal to publish; creating it never merges or deploys anything. */
export interface StudioPublishProposal {
  readonly version: StudioVersion;
  readonly allowed: boolean;
  readonly reason: string;
  readonly decision: AccessDecision;
  readonly paths: readonly string[];
  readonly snapshot: string;
}

/** Anything the studio refuses before reading or writing a file. */
export class StudioError extends Error {
  readonly code:
    | "studio.invalid-input"
    | "studio.unknown-page"
    | "studio.path-denied"
    | "studio.invalid-asset"
    | "studio.invalid-front-matter";

  constructor(code: StudioError["code"], message: string) {
    super(message);
    this.name = "StudioError";
    this.code = code;
  }
}
