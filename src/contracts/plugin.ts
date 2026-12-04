import type { Page, Site } from "./content.ts";
import type { Diagnostic } from "./diagnostic.ts";
import type { OutputFile } from "./output.ts";
import type { AccessCapability } from "./permissions.ts";

/** A value or a promise of one. */
export type MaybePromise<T> = T | Promise<T>;

/** A page's Markdown before parsing, as the markdown hook sees it. */
export interface MarkdownSource {
  /** The page path relative to the site root. */
  readonly path: string;
  /** The page body after includes, before parsing. */
  readonly markdown: string;
}

/** The hooks a plugin can implement. The engine runs each hook of every plugin in the order the code file lists them. */
export interface PluginHooks {
  /**
   * Called for each page in the Markdown stage, before parsing. The text it returns is parsed instead, and it must keep
   * the same line count so heading and diagnostic positions stay valid.
   */
  markdown?(source: MarkdownSource): MaybePromise<string>;
  /** Called for each page after its Markdown is parsed and before the site model is assembled. */
  content?(page: Page): MaybePromise<Page>;
  /** Called once per final page, after the content hook. Its findings are added to the build. */
  validate?(page: Page): MaybePromise<readonly Diagnostic[]>;
  /** Called once with the assembled site model, before rendering. */
  model?(site: Site): MaybePromise<Site>;
  /** Called once with the files the outputs produced, before they are written. */
  outputs?(files: readonly OutputFile[], site: Site): MaybePromise<readonly OutputFile[]>;
}

/** A plugin: a name for diagnostics and the hooks it implements. */
export interface Plugin extends PluginHooks {
  /** The plugin's name, shown in diagnostics; unique among the plugins of one site's code file. */
  readonly name: string;
  /**
   * The plugin's own version. A cached build is reused only while this stays the same, so bump it when the plugin's
   * behavior changes without its code or declared inputs changing.
   */
  readonly version?: string;
  /** Settings that shape the plugin's output; a change retires a cached build. Compared by JSON value, not by identity. */
  readonly settings?: unknown;
  /**
   * The site-relative files the plugin reads, with `/` separators. Their bytes are part of the build cache key, so a
   * change rebuilds. A plugin that omits this list declares that its inputs cannot be tracked, and every build of a
   * site that lists it runs cold; `[]` declares that it reads no file.
   */
  readonly inputs?: readonly string[];
}

/** What the site's code file default-exports: plugins and nothing else. */
export interface CodeConfig {
  /** Plugins, applied in order. */
  readonly plugins: readonly Plugin[];
}

/** The local extension manifest format this build reads. */
export type ExtensionManifestVersion = 1;

/** A hook a local extension may run, named like the plugin hook it implements. */
export type ExtensionCapability = "markdown" | "content" | "validate" | "model" | "outputs";

/** A permission is one access capability: `read`, `write`, `execute`, `network`, or `publish`. */
export type ExtensionPermission = AccessCapability;

/** The SHA-256 of the extension entry file, checked before the file is ever run. */
export interface ExtensionIntegrity {
  readonly algorithm: "sha256";
  /** Lowercase hexadecimal SHA-256 of the entry file's bytes. */
  readonly digest: string;
}

/** One versioned local extension manifest. It is data: reading it never runs the extension. */
export interface ExtensionManifest {
  readonly version: ExtensionManifestVersion;
  /** Stable name, unique per configured path, shown in diagnostics. */
  readonly name: string;
  /** The entry file, relative to the extension directory; absolute paths and `..` are refused. */
  readonly entry: string;
  /** The hooks the extension implements. */
  readonly capabilities: readonly ExtensionCapability[];
  /** The access the extension asks the host to grant before it runs. */
  readonly permissions: readonly ExtensionPermission[];
  readonly integrity: ExtensionIntegrity;
}

/** What the host allows every discovered extension to request. A permission outside it is refused. */
export interface ExtensionGrant {
  readonly version: 1;
  readonly permissions: readonly ExtensionPermission[];
}

/** One located preflight problem: a JSON Pointer into the manifest and a stable code. */
export interface ExtensionProblem {
  /** JSON Pointer to the offending value, such as `/permissions/1`; `""` is the document. */
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

/** The preflight result of one discovered manifest. `ready` means every check passed and nothing ran. */
export interface ExtensionPreflight {
  readonly version: 1;
  readonly status: "ready" | "refused";
  /** The manifest name, or the manifest path when its name is unreadable. */
  readonly name: string;
  /** The manifest path relative to the discovery root, with `/` separators. */
  readonly path: string;
  /** The entry as declared, even when it was refused. */
  readonly entry: string;
  /** Declared capabilities in contract order. */
  readonly capabilities: readonly ExtensionCapability[];
  /** Declared permissions in contract order. */
  readonly permissions: readonly ExtensionPermission[];
  readonly integrity?: ExtensionIntegrity;
  readonly problems: readonly ExtensionProblem[];
}

/** The result of discovering every configured extension path. */
export interface ExtensionDiscovery {
  readonly version: 1;
  /** `ready` exactly when every manifest was read and no problem was reported. */
  readonly status: "ready" | "refused";
  /** One entry per readable manifest, sorted by name then path. */
  readonly extensions: readonly ExtensionPreflight[];
  /** Problems with a configured path or the manifest file itself, in configured path order. */
  readonly problems: readonly ExtensionProblem[];
}

/** What {@link discoverExtensions} reads: a site root, the configured extension directories, and one grant. */
export interface ExtensionDiscoveryInput {
  /** Absolute site root; every configured path is resolved under it. */
  readonly root: string;
  /** Site-relative extension directories, each holding `mizzen.extension.json`. */
  readonly paths: readonly string[];
  readonly grant: ExtensionGrant;
}
