# Jekyll import

Status: version 1, specified for 0.3.0 (`030-jekyll-import`, #1585, #1675, #1678, #1683). This note fixes the public
contract; the importer lives in `src/import/jekyll/` and is selected by `mizzen import jekyll`.

A Jekyll source is an ordinary folder: `_config.yml`, Markdown pages, collections under `_<name>/`, posts under
`_posts/`, and static files beside them. The import reads that folder, maps every file, preserves the URL each page
answers at, and reports everything it cannot carry at the source span where it is written. It never runs a plugin,
never reads the generated `_site/` folder, and never guesses a page URL.

## Terms

- **Source** is the folder the command is given. It is read-only: a preview writes nothing and `--out` writes only to a
  separate empty folder outside it.
- **Page** is a Markdown file outside `_<collection>/` folders. A **collection item** is a Markdown file under
  `_<name>/`, including `_posts/`.
- **Permalink** is the output URL. A **template** is a string with `:name` placeholders, such as
  `/:collection/:path/`.
- **Mapping** is one row per input file: its kind, destination, URL, or the reason it has none.
- **Accuracy** is the existing report: a converted block is `full`, a warning makes it `approximate`, and a file with no
  destination is `manual`.

## Version boundary

`JEKYLL_IMPORT_VERSION` is `1`, defined in `src/import/jekyll/contract.ts` and asserted by the contract test. The import
rides on the existing importer contract (`src/import/contract.ts`) and on mapping record version 1
(`src/import/mapping.ts`). It adds one optional field, `ImportedPage.url`, so a page keeps the exact Jekyll URL instead
of a URL derived from its destination; every importer that omits the field keeps its old behavior.

Additive placeholder, collection, or diagnostic coverage keeps version 1; a change to the meaning of a file kind, a
permalink style, or an existing diagnostic code bumps it. An unsupported permalink placeholder is never silently
upgraded to a later version's behavior.

The importer is not a package subpath: the package exports only `.`, `./contracts`, `./reports`, and `./package.json`.
Its public interface is the command `mizzen import jekyll <dir> [--out <folder>]`, and its result is the mapping record
the command writes.

## Input

The command accepts one folder and reads:

| Path | Kind | Treatment |
| --- | --- | --- |
| `_config.yml`, `_config.yaml` | config | `title`, `description`, `lang`, `url`, `baseurl`, `collections`, and `permalink` are read as YAML; nothing is executed. |
| `*.md`, `*.markdown` | content | Converted to the same path ending in `.md`; the exact URL is written as `permalink`. |
| `_posts/**` | content | A post; the date comes from its front matter or its `YYYY-MM-DD-title` file name. |
| `_<name>/**` | content | A collection item only when `collections.<name>.output` is `true`; otherwise the files are reported as unsupported. |
| `_layouts/`, `_includes/`, `_sass/`, `_plugins/`, `_data/`, `_drafts/` | unsupported | The destination theme or an equivalent page replaces it; each file says why it has none. |
| `_site/`, `.jekyll-cache/`, `vendor/`, `node_modules/` | unsupported | Generated or vendored folders are never read. |
| known static extensions | asset | Copied unchanged to the same path. |
| anything else | unsupported | Reported with the reason; an HTML page is not converted by guessing. |

The config is optional only in the sense that a missing or unreadable `_config.yml` is an error, not a silent default:
the import reports it and writes no pages.

## URL rules

A page URL comes from the first rule that names one:

1. front matter `permalink` on the page;
2. `collections.<name>.permalink` for a collection item;
3. the site `permalink` for a post, or `pretty` for the extensionless page style;
4. the Jekyll defaults: a page keeps its path with `.html` (an `index` page answers at its folder), a post uses the
   `date` style, and any other collection uses `/:collection/:path/`.

The built-in styles are `date`, `pretty`, `ordinal`, and `none`. The supported placeholders are:

| Placeholder | Value |
| --- | --- |
| `:year`, `:short_year` | the post date's four- or two-digit year |
| `:month`, `:i_month`, `:short_month`, `:long_month` | the month, padded, unpadded, short name, or long name |
| `:day`, `:i_day`, `:y_day` | the day, unpadded, or the three-digit day of year |
| `:hour`, `:minute`, `:second` | the time in the front matter's `date` |
| `:title`, `:slug` | the front matter `slug`, else the title, else the file name, slugified |
| `:categories` | the front matter categories, slugified and joined with `/` |
| `:collection` | the collection name, such as `posts` or `field-notes` |
| `:path`, `:name`, `:basename` | the path inside the collection, the file name, and the name without its date prefix |
| `:output_ext` | `.html` |

A template that names an unknown placeholder, or uses a date placeholder on a page without a date, is an **error** at
the line that declares it; the page gets no destination instead of a guessed URL. `baseurl` becomes the site `base`,
so every URL and internal link carries it.

## Front matter and Liquid

`title`, `description`, `date`, `categories`, `tags`, `author`, `image`, `excerpt`, `lang`, `published`,
`last_modified_at`, `canonical_url`, `redirect_from`, `redirect_to`, `search`, `toc`, and `order` carry over. A
`permalink` line is rewritten to the exact URL above. `layout` and every other unknown key are commented out at their
own line and reported, so a Jekyll layout name never becomes a theme error and no value is dropped. The page body is
left byte for byte.

Jekyll Liquid is not executed. Each `{% tag %}` outside a code fence is reported at its line and column as one manual
item, and the source stays in the page. A plugin named by `plugins` is reported at its line in `_config.yml`; a
`theme`, `remote_theme`, or `defaults` block is reported the same way because applying it would invent behavior.

## Diagnostics

Every finding carries the source path and a 1-based inclusive span. A warning leaves the content readable and makes
its block `approximate`; an error stops the import from writing.

| Code | Reported at | When |
| --- | --- | --- |
| `import-jekyll.config-invalid` | the config file, or its first invalid YAML line | `_config.yml` is missing or not valid YAML |
| `import-jekyll.plugin` | the plugin entry's line | a plugin's generated output has no import equivalent |
| `import-jekyll.theme` | the `theme`/`remote_theme` line | a theme has no import equivalent |
| `import-jekyll.defaults` | the `defaults` line | Jekyll's scoped defaults are not applied |
| `import-jekyll.permalink` | the permalink's line in the page or config | a placeholder is unknown, or a date placeholder has no date |
| `import-jekyll.front-matter` | the key's line | a Jekyll key has no Mizzen equivalent and is kept as a comment |
| `import-jekyll.liquid` | the tag's line and columns | a Liquid tag cannot be executed or mapped |

An unsupported file is reported once in the mapping with its reason; it is not a separate diagnostic.

## Output

The command prints the existing report: the mapping per file, accuracy and coverage, then every manual item and the
counts. With `--out`, the generated project holds `mizzen.yml`, the converted pages with their `permalink`, the copied
assets, and `.mizzen-import.json` with the mapping, accuracy, and coverage. A page's destination is a stable path in
the generated project (`field-notes/first-note.md`, `posts/2026-01-15-launch.md`); its URL is the exact Jekyll URL.

## Determinism

Input files are visited in code-point order, diagnostics are reported in conversion order, and no map iteration decides
an output order. Two imports of one folder produce byte-identical output; no clock, environment value, absolute path,
or network read decides anything.

## Fixture and expected results

`test/fixtures/verified-change/jekyll-import/` is the representative source:

| Fixture | Expected |
| --- | --- |
| `_config.yml` | title `Beacon Handbook`, one output collection with `permalink: /notes/:path/`, and the `jekyll-feed` plugin. |
| `index.md` | the root page, a relative page link, and a root image. |
| `about.md` | page-level `permalink: /about/`. |
| `guide/setup.md` | the default `/guide/setup.html`, and the unsupported `layout` at line 3. |
| `plugin-page.md` | `{% include %}` and `{% seo %}` reported at lines 6 and 8. |
| `_posts/2026-01-15-launch.md` | the date permalink `/releases/2026/01/15/launch.html`. |
| `_field-notes/first-note.md` | the custom collection permalink `/notes/first-note/`. |
| `assets/orbit.svg` | an image copied unchanged. |
| `_layouts/default.html` | an unsupported file with no destination. |

`expected.json` is the checked-in result the contract test pins and the importer test reproduces.
`test/jekyll-import-contract.test.ts` checks the fixture against this note. `test/import-jekyll/` covers the permalink
expansion, front matter and Liquid conversion, collections, links, assets, deterministic output, and a real build.
`test/verified-change/jekyll-import.test.ts` is case `acc-030-jekyll-import`: it compiles the package into a temporary
folder, symlinks `node_modules` and `schema`, imports the compiled importer and build stages, and checks the same URLs,
collection, asset, manual items, and byte-identical output. An absent or unexecuted case fails the release gate.

## Conformance

A producer conforms when the mapping it builds from the fixture is byte-identical to `expected.json`, when
`/guide/setup.html` and `/about/` answer where they did in Jekyll, when the collection item answers at
`/notes/first-note/`, and when the unsupported plugin and Liquid tags are visible manual items. Registering this
scenario in the release ledger happens with the release epic, which owns `release/scope.json`; this note and the
acceptance test are the ledger evidence until then.
