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
