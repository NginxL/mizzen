/**
 * The theme's social contract: what a theme tells the `social-images` output so it can draw share images from SVG
 * templates the theme ships. A theme's manifest (`src/index.ts`) exports `social`, either as its own export or as a
 * field of `theme` beside `name` and `folders`. The engine knows no theme name and no preset name: a preset is the theme's own idea, and it
 * reaches the engine only as the tokens and fonts `resolve` returns for the site's `theme.options`.
 */

/**
 * What a theme's `social.resolve` returns for one site.
 *
 * A token name matches `[a-z][a-z0-9-]*`. A token value is a color (`#rrggbb` or `#rrggbbaa`), a plain number
 * (`12`, `0.5`, `-4`), or a font family name (letters, digits, spaces, hyphens, and underscores). Anything else is
 * refused with a diagnostic at the theme manifest, so a template never receives markup or a URL through a token.
 */
export interface ThemeSocialResolved {
  /** Token values by name; a template writes `token(<name>)` in an attribute value to use one. */
  readonly tokens: Readonly<Record<string, string>>;
  /** Font files the theme's images are drawn with, relative to the theme root: `.ttf`, `.otf`, or `.woff`. They load after the site's `social.fonts`. */
  readonly fonts: readonly string[];
}

/** The social images a theme supplies. */
export interface ThemeSocial {
  /** The folder of `<name>.svg` templates, relative to the theme root. Default `social`. */
  readonly templates?: string;
  /**
   * Turns the site's `theme.options` into the tokens and fonts the templates use. The engine calls it once per build,
   * in the main thread, and it must not read the network or the clock, so the images stay deterministic.
   */
  resolve(options: Readonly<Record<string, unknown>>): ThemeSocialResolved;
}
