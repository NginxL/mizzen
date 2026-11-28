---
title: Social images from a theme
description: A theme can ship SVG templates, presets, and fonts for share images. Where the engine looks for a template, how token() fills colors and sizes, and how a site overrides a theme template.
layout: doc
permalink: /social-images/
---

The [social images](/data/social-images/) output draws one share image per page from an SVG template. A theme can ship those templates itself, so a site that turns `social` on gets images in the theme's look without writing an SVG. The engine knows no theme name and no preset name; a theme tells it what to draw with, and the site's `theme.options` choose among the theme's own presets.

## Turn it on

A site sets `social` in `mizzen.yml`. With a theme that ships a `default` template, an empty value is enough:

```yaml
social: {}
theme:
  options:
    preset: warm
```

Without `template`, the engine uses the theme's `default.svg` when the theme ships one. When it does not, and the site names no template, no image is drawn, as before themes shipped templates.

## Where a template is found

For a template named `card`, the engine looks in this order and stops at the first file it finds:

1. The site: `<source>/_templates/social/card.svg`.
2. The theme: `<theme root>/<templates folder>/card.svg`. The folder is the theme's `social.templates`, `social` by default.

A site template with the same name as a theme template replaces it, so a site overrides one image without giving up the rest of the theme. When neither place has the file, the `social.template-missing` diagnostic names both paths. A theme template is read only from inside the theme folder; one that is a link out of it is refused with `social.template-invalid`.

Pages choose a template as before: `social.template` in `mizzen.yml` for the site, or `social: card` in a page's front matter.

## Fill colors and sizes with tokens

A theme's presets reach a template as tokens. Write `token(<name>)` in an attribute value:

```xml
<rect width="1200" height="630" fill="token(bg)"/>
<text data-slot="title" font-family="token(family)" font-size="token(title-size)" fill="token(ink)">Page title</text>
```

A token name is lowercase letters, digits, and hyphens, and starts with a letter. A value is a color (`#rrggbb` or `#rrggbbaa`), a plain number, or a font family name; anything else, markup or a URL included, is refused when the theme resolves its tokens. A token works in attribute values only, and never in `href`, `xlink:href`, or `style`: the engine reports `social.token-forbidden` for those. A name the theme did not define is `social.token-unknown`, at the attribute, with the known names in the help.

Tokens fill the attributes before the slot text is fitted, so a token can set `font-size` and `font-family` too. A theme template is hashed with the tokens it uses, so editing one token redraws the images whose template uses it and reuses the rest from the cache.

## Fonts

The theme names font files, relative to its root, in what `resolve` returns. They load after the site's own `social.fonts`, and no system font is ever used. A site font and a theme font of the same family and weight collide, so a site that needs its own face for a theme template should use a different family name.

## What a theme writes

A theme exports `social` from its manifest, `src/index.ts`, either on its own or as a field of `theme`:

```ts
export const social = {
  templates: "social",
  resolve(options) {
    const preset = presets[options.preset] ?? presets.warm;
    return { tokens: preset.tokens, fonts: ["fonts/body-400.woff"] };
  },
};
```

`resolve` receives the site's `theme.options`, runs once per build, and must be deterministic. The types are `ThemeSocial` and `ThemeSocialResolved` in the contracts entry. A `social` of the wrong shape is reported as `registry.invalid-social` at the manifest, and the build goes on without it.
