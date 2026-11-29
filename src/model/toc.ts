import type { TocConfig } from "../contracts/config.ts";
import type { FrontMatter, Heading, Page } from "../contracts/content.ts";

/** The heading levels a table of contents lists. */
export type TocRange = Exclude<ResolvedToc, false>;

type ResolvedToc = NonNullable<Page["toc"]>;

/** The heading levels a table of contents lists when neither the site nor the page says otherwise: `h2` and `h3`. */
export const DEFAULT_TOC: TocRange = Object.freeze({ min: 2, max: 3 });

/** The TOC value to expose in page JSON and MCP. Omit the default range. */
export function customToc(toc: Page["toc"]): ResolvedToc | undefined {
  if (toc === undefined || (toc !== false && toc.min === DEFAULT_TOC.min && toc.max === DEFAULT_TOC.max)) return undefined;
  return toc;
}

/** True for a heading level the model carries: an integer from 1 to 6. */
function isLevel(value: unknown): value is Heading["depth"] {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 6;
}

/** What a `toc` value resolved to, and what was wrong with it. */
export interface TocResolution<T = ResolvedToc> {
  /** The range or `false`; a value with a problem falls back to what it overrides. */
  readonly toc: T;
  /** One sentence per problem, for a `toc.range` diagnostic; empty when the value is valid. */
  readonly problems: readonly string[];
}

/**
 * Applies a `{ min, max }` override to a base range. Each given level must be an integer from 1 to 6, and the result
 * must not have `min` above `max`. An invalid override changes nothing, so the base survives.
 */
function overlay(base: TocRange, value: { readonly min?: unknown; readonly max?: unknown }, where: string): TocResolution<TocRange> {
  const problems: string[] = [];
  for (const key of ["min", "max"] as const) {
    if (value[key] !== undefined && !isLevel(value[key])) {
      problems.push(`${where}.${key} must be a heading level, an integer from 1 to 6.`);
    }
  }
  if (problems.length > 0) return { toc: base, problems };
  const min = isLevel(value.min) ? value.min : base.min;
  const max = isLevel(value.max) ? value.max : base.max;
  if (min > max) {
    return { toc: base, problems: [`${where}.min (${min}) is greater than ${where}.max (${max}).`] };
  }
  return { toc: { min, max }, problems: [] };
}

/** True when `value` is a plain mapping. */
function isMapping(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Resolves the site's default range from `mizzen.yml`: levels 2 to 3 unless `toc` changes them. */
export function resolveSiteToc(site: TocConfig | undefined): TocResolution<TocRange> {
  if (site === undefined) return { toc: DEFAULT_TOC, problems: [] };
  return overlay(DEFAULT_TOC, site, "toc");
}

/**
 * Resolves a page's `Page.toc` from the site default and the page's `toc` front matter: unset keeps the default,
 * `false` turns the table of contents off, and a mapping overrides `min`, `max`, or both. Any other value is a
 * problem and keeps the default.
 */
export function resolveToc(site: TocConfig | undefined, page: FrontMatter["toc"] | undefined): TocResolution {
  const base = resolveSiteToc(site).toc;
  if (page === undefined) return { toc: base, problems: [] };
  if (page === false) return { toc: false, problems: [] };
  if (!isMapping(page)) return { toc: base, problems: ["toc must be false or a mapping with min and max."] };
  return overlay(base, page, "toc");
}
