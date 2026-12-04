# Jekyll import fixture

A small, self-contained Jekyll source for the `030-jekyll-import` epic. `source/` is the pinned, read-only project;
the files beside it are its expected results. It holds no credentials and needs no export service; everything is read
from this folder.

Format reference: [Jekyll documentation](https://jekyllrb.com/docs/),
[collections](https://jekyllrb.com/docs/collections/), and
[permalinks](https://jekyllrb.com/docs/permalinks/).

## Expected inventory

| Source | Kind | Destination | What it proves |
| --- | --- | --- | --- |
| `source/_config.yml` | config | `mizzen.yml` | the title, description, language, collections, and permalink rule are read, never executed |
| `source/index.md` | content | `index.md` | a page at the site root with a relative page link and a root image |
| `source/about.md` | content | `about.md` | a page-level `permalink` answers at `/about/` |
| `source/guide/setup.md` | content | `guide/setup.md` | the default page URL keeps `.html`, and an unsupported `layout` is reported at its line |
| `source/plugin-page.md` | content | `plugin-page.md` | two Liquid tags are reported at their lines and their source is kept |
| `source/_posts/2026-01-15-launch.md` | content | `posts/2026-01-15-launch.md` | a post uses the date permalink with its category: `/releases/2026/01/15/launch.html` |
| `source/_field-notes/first-note.md` | content | `field-notes/first-note.md` | a collection with a custom permalink answers at `/notes/first-note/` |
| `source/assets/orbit.svg` | asset | `assets/orbit.svg` | a local image is copied unchanged |
| `source/_layouts/default.html` | unsupported | none | a Jekyll layout has no destination and says why |

## Expected results

- URLs: `/`, `/about/`, `/guide/setup.html`, `/plugin-page.html`, `/releases/2026/01/15/launch.html`,
  `/notes/first-note/`, and `/assets/orbit.svg`.
- Diagnostics: one `import-jekyll.plugin` warning for `jekyll-feed`, one `import-jekyll.front-matter` warning for
  `layout` at `guide/setup.md:3`, and one `import-jekyll.liquid` warning per Liquid tag at `plugin-page.md:6` and
  `plugin-page.md:8`.
- Accuracy: the pages with warnings are approximate at those lines; the other pages, the image, and the config are
  full. The layout is a manual item because it has no destination.
- Two imports of the same folder write the same bytes, in the same order.

`expected.json` is the checked-in result the contract test pins and the importer test reproduces.
