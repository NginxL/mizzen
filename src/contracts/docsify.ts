/**
 * The Docsify shell configuration as data: the site name, homepage, sidebar, cover, navbar, router mode, aliases, and
 * plugins the `window.$docsify` object names, each with the line that writes it. A setting the import does not carry is
 * named with its position; it is never silently mapped or dropped.
 */
import type { Diagnostic } from "./diagnostic.ts";

/** Whether the import carries one shell setting. */
export type DocsifySettingState = "supported" | "unsupported";

/** How Docsify writes browser routes: a hash (`#/guide`), or a history path (`/guide`). */
export type DocsifyRouterMode = "hash" | "history";

/** One `window.$docsify` key. */
export interface DocsifySetting {
  /** The key exactly as the shell writes it, such as `loadSidebar`. */
  readonly key: string;
  /** 1-based line of the key. */
  readonly line: number;
  readonly state: DocsifySettingState;
  /** Why the setting has no import equivalent; present exactly when `state` is `unsupported`. */
  readonly reason?: string;
}

/** One plugin the shell loads, from the `plugins` list or a plugin script. */
export interface DocsifyPlugin {
  /** The identifier or string the shell names, such as `DocsifySearch`. */
  readonly name: string;
  /** 1-based line of the plugin reference. */
  readonly line: number;
}

/** One browser route alias: the old address and the route it loads. */
export interface DocsifyAlias {
  /** The old address, starting with `/`. */
  readonly from: string;
  /** The route it rewrites to, as written. */
  readonly to: string;
  /** 1-based line of the alias key. */
  readonly line: number;
}

/** The parsed shell configuration, one canonical document. */
export interface DocsifyConfiguration {
  readonly version: 1;
  readonly format: "mizzen-docsify-config";
  /** The shell file's path relative to the source root. */
  readonly file: string;
  /** The site name the shell declares, when it names one. */
  readonly name?: string;
  /** The Markdown file the `/` route loads, relative to the source root. */
  readonly homepage: string;
  /** The sidebar file when the shell loads one, relative to the source root. */
  readonly sidebar?: string;
  /** The cover file when the shell loads one, relative to the source root. */
  readonly coverpage?: string;
  /** The header navigation file when the shell loads one, relative to the source root. */
  readonly navbar?: string;
  readonly routerMode: DocsifyRouterMode;
  /** Every plugin reference, in shell order. */
  readonly plugins: readonly DocsifyPlugin[];
  /** Every route alias, in shell order. */
  readonly aliases: readonly DocsifyAlias[];
  /** Every setting the shell names, in line order. */
  readonly settings: readonly DocsifySetting[];
}

/** What the parser found: the configuration, or every reason it refused the shell. */
export interface DocsifyConfigurationResult {
  readonly config?: DocsifyConfiguration;
  readonly diagnostics: readonly Diagnostic[];
}
