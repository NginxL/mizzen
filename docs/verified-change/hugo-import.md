# Hugo Import

Status: version 1, specified for 0.3.0 (`030-hugo-import`, #1679, #1684, #1686, #1691). This note fixes the public
contract; the configuration parser compiles into the package as `dist/import/hugo/config.js`, the page converter as
`dist/import/hugo/page.js`, the importer as `dist/import/hugo/index.js`, and the types ship from
`@velella/mizzen/contracts` with `HUGO_IMPORT_VERSION`.

Hugo builds a site from a configuration file, a content folder, and a static folder. Content can be a plain Markdown
page or a page bundle: `index.md` beside the images and files it uses. Pages carry YAML or TOML front matter with
settings such as `draft`, `weight`, `aliases`, and taxonomy terms, and their bodies call shortcodes such as `figure`,
`ref`, and `youtube`. Only some of that has a Mizzen equivalent. The import reads every key and shortcode as data, so
each one the engine cannot carry appears, with its line, in the accuracy report instead of being dropped.

Parsing is local and deterministic: one file's text in, one document out. No clock, network, environment, or file read
decides a value, and the same source gives the same files bytes in any run.

## Version boundary

- `HUGO_IMPORT_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant.
- Version 1 reads `hugo.toml`, `hugo.yaml`, `hugo.yml`, `hugo.json`, `config.toml`, `config.yaml`, `config.yml`, or
  `config.json`, in that order of preference.
- The configuration is read from the top level. A key version 1 carries is `baseURL`, `title`, `contentDir`, and
  `staticDir`. Every other key is reported with `hugo.unsupported` and its line rather than guessed; Hugo adds keys
  between releases, so an unknown key is a warning, not a refusal.
- TOML is read as the subset a Hugo configuration and TOML front matter use: comments, dotted keys, `[table]` headers,
  and one string, number, boolean, date, or list of those per line. An array of tables, an inline table, or a
  multi-line string is refused at its line with `hugo.config` or `hugo.front-matter`, so no value is invented.
- An added field keeps version 1. Removing a field, or changing what `base`, `contentDir`, `staticDir`, a key's
  `state`, or a shortcode's `state` means, bumps the version.

The contract types live in `src/contracts/hugo.ts` and are type-only. The package entry stays `version` only and the
public subpaths stay `.`, `./contracts`, `./reports`, and `./package.json`.

## Input shape

`readHugoConfigurationOf(file, text)` takes the configuration file's path relative to the source root and its exact
text. The importer reads the first of `HUGO_CONFIG_FILES` that the source holds.

`convertHugoPage(source, contents, taxonomies, options)` takes one page's path relative to the source root, its exact
text, the configuration's taxonomies, and the source file list with the content and static folders.

## Output shape

`readHugoConfigurationOf` returns a `HugoConfigurationResult`: either a configuration, or the positioned diagnostics
that refused it.

| Field | Meaning |
| --- | --- |
| `version` | `1`. |
| `format` | `"mizzen-hugo-config"`. |
| `file` | The configuration path the parser read. |
| `title` | The site title; `""` when the file names none. |
| `base` | The path part of `baseURL`, normalized without a trailing slash; `""` at the root. |
| `contentDir` | The content folder, without a trailing slash; `content` by default. |
| `staticDir` | The static folder, without a trailing slash; `static` by default. |
| `taxonomies` | Every taxonomy as `{ name, line }`, where `name` is the front matter key such as `tags`. |
| `settings` | Every top-level key as `{ key, line, state, reason? }`, in line order. |

`convertHugoPage` returns a `HugoPage` with the page's `source`, its `destination`, the converted `contents`, every
front matter key as a `HugoSetting` in line order, every shortcode as a `HugoShortcode` in line order, and the
`diagnostics` the conversion found.

## What the importer maps

- `baseURL: https://docs.example.com/handbook/` makes the generated config carry `base: "/handbook"`, and every
  mapped page and bundle-asset URL starts with it. `title` becomes the generated config's `title`.
- `contentDir` and `staticDir` name the folders. Markdown pages under the content folder keep their relative path; a
  section's `_index.md` becomes `index.md`, because Mizzen's folder index is `index.md`.
- A page-bundle resource, such as `content/guide/cover.png` beside `content/guide/index.md`, is copied beside its page
  as `guide/cover.png`. A `figure` or Markdown image that names it is rewritten to the copied URL.
- Every file under the static folder is copied to the site root path it is served from: `static/images/logo.svg`
  becomes `images/logo.svg`, so a link written as `/images/logo.svg` keeps answering.
- `layouts/`, `themes/`, `archetypes/`, `data/`, `i18n/`, `assets/`, and `resources/` are reported as unsupported
  files with their reason: the Lateen theme owns layouts, the import copies static files only, and Mizzen reads pages.

### Front matter

| Hugo | Mizzen | Result |
| --- | --- | --- |
| `title`, `description`, `image` | same key | carried. |
| `weight` | `order` | carried, so folder navigation sorts as Hugo did. |
| `aliases` | `redirect_from` | carried. |
| `draft: true` | `published: false` | carried; `draft: false` is Mizzen's default and adds nothing. |
| a taxonomy key such as `tags` or `categories` | none | reported with `hugo.taxonomy`; the terms are kept as a comment. |
| `date`, `lastmod`, `layout`, `slug`, `type`, `params`, … | none | reported with `hugo.front-matter`; the key and its value are kept as a comment. |

A page's YAML front matter is re-serialized as YAML; TOML front matter is decoded and written as YAML. The body is
never reparsed. A front matter block that is absent or unclosed is left for the engine to report, so the importer never
guesses at half a page.

### Shortcodes

| Form | Result |
| --- | --- |
| `{{< figure src="cover.png" title="Cover" caption="The guide cover" >}}` | mapped to `![The guide cover](cover.png "Cover")`; `src` is checked against the source files. |
| `{{< ref "guide/setup.md#setup" >}}`, `{{< relref "guide/setup" >}}` | mapped to a site-root Markdown link to the imported page, anchor kept; the page is checked against the content folder. |
| any other form, such as `youtube` or a paired `note` | reported with `hugo.shortcode` at its opening line and left as written. |

A `figure` whose image the source does not hold is reported with `hugo.asset-missing` and left as written. A `ref`
whose page the source does not hold is reported with `hugo.page-missing` and left as written. Shortcodes inside fenced
code are not touched or reported, and inline code is left alone.

## Diagnostics

Every diagnostic is a stable code, one sentence, and a position in the source file it names.

| Code | Severity | Meaning |
| --- | --- | --- |
| `hugo.config-missing` | error | The source holds no Hugo configuration file. |
| `hugo.config` | error / warning | The configuration is not YAML/TOML the import reads, a value has the wrong type, or a taxonomy is malformed. |
| `hugo.directory` | error | `contentDir` or `staticDir` is not a relative folder inside the source, or the content folder is absent. |
| `hugo.unsupported` | warning | A known or unknown configuration setting has no Mizzen equivalent; the item is listed with its line. |
| `hugo.front-matter` | error / warning | The front matter is not a mapping the import reads, or a key has no Mizzen equivalent and is kept as a comment. |
| `hugo.taxonomy` | warning | A page lists terms for a taxonomy; Mizzen has no taxonomy model and keeps them as a comment. |
| `hugo.shortcode` | warning | A shortcode form has no Mizzen equivalent and is left as written. |
| `hugo.asset-missing` | warning | A `figure` names a file the import does not copy. |
| `hugo.page-missing` | warning | A `ref` names a page the import does not copy. |

A warning keeps the import and marks the block approximate; an error refuses the configuration or the page and leaves
the file without a faithful destination. The accuracy report the command already prints therefore lists every
unsupported setting, key, and shortcode.

## Fixtures

`test/fixtures/verified-change/hugo-import/` holds a self-contained Hugo site and its expected results:

| Fixture | Expected |
| --- | --- |
| `source/hugo.toml` | Locks `baseURL` under `/handbook/`, the two folders, two taxonomies, and `params`/`markup` settings. |
| `source/content/` | Four pages: a YAML site home, a leaf bundle with its PNG, a page with mapped and unmapped shortcodes, and a draft with TOML front matter. |
| `source/static/` | A text file and an image, copied to the paths the source serves them from. |
| `source/layouts/`, `source/themes/`, `source/assets/`, `source/README.md` | Unsupported files with their reasons. |
| `expected.json` | The pinned configuration, page contents, front matter keys, shortcodes, assets, unsupported files, diagnostics, and rewritten links. |

`test/hugo-toml.test.ts` covers the TOML subset. `test/hugo-config.test.ts` covers the configuration parser: the
supported spans, every unsupported setting's line, the directory boundary, and refused input. `test/hugo-page.test.ts`
covers front matter and shortcodes, including fenced code and a missing reference. `test/import-hugo.test.ts` covers
the importer: pages, bundle assets, static files, unsupported files, deterministic ordering, and the accuracy report.
`test/verified-change/hugo-import.test.ts` (`acc-030-hugo-import`) compiles the package and runs the same fixture from
the installed artifact, so an absent or unexecuted case fails the release gate.

## Conformance

A producer conforms when the document it parses from the fixture's configuration and pages equals `expected.json`,
including every setting's line, state, front matter key, shortcode, and rewritten link. A consumer conforms when it
reads the JSON and agrees on `base`, `contentDir`, `staticDir`, `taxonomies`, and `settings` without importing the
engine. Conformance is claimed only for the fields the fixture exercises. Registering this scenario in the release
ledger happens with the release epic, which owns `release/scope.json`; this note and the acceptance test are the ledger
evidence until then.
