# Docsify import

Status: version 1, specified for 0.3.0 (`030-docsify-import`, #1688, #1692, #1696). This note fixes the public
contract; the shell parser compiles into the package as `dist/import/docsify/config.js`, the sidebar reader as
`dist/import/docsify/sidebar.js`, the page converter as `dist/import/docsify/page.js`, and the importer as
`dist/import/docsify/index.js`. The types ship from `@velella/mizzen/contracts` with `DOCSIFY_IMPORT_VERSION`.

A Docsify site is a folder of Markdown pages plus one `index.html` that writes `window.$docsify`. The browser turns a
route such as `#/guide/install` into `guide/install.md`, loads the sidebar and cover beside the page, and renders Vue
templates. The import reads the same folder as data, maps every route to a static page and URL, generates the
navigation from the sidebar and navbar, merges the cover above the home page, and reports everything it cannot carry
at the line where it is written. It never executes the shell, a plugin, or a template, reads no generated folder, and
never guesses a route.

## Terms

- **Source** is the folder the command is given. It is read-only: a preview writes nothing and `--out` writes only to a
  separate empty folder outside it.
- **Shell** is `index.html`, the one file that names the Docsify configuration.
- **Route** is the browser path Docsify derives from a Markdown file: `README.md` answers at `/`, `guide/README.md` at
  `/guide/`, and `guide/install.md` at `/guide/install`.
- **Mapping** is one row per input file: its kind, destination, URL, or the reason it has none.
- **Accuracy** is the existing report: a converted block is `full`, a warning makes it `approximate`, and a file with no
  destination or an error is `manual`.

## Version boundary

`DOCSIFY_IMPORT_VERSION` is `1`, exported from `@velella/mizzen/contracts` as an integer constant and asserted by the
contract test. The import rides on the existing importer contract (`src/import/contract.ts`) and on mapping record
version 1 (`src/import/mapping.ts`); it adds no field to either.

Version 1 reads the `window.$docsify` keys listed below, the Docsify file names `_sidebar.md`, `_navbar.md`, and
`_coverpage.md`, and the route rules in this note. Additive key, directive, or diagnostic coverage keeps version 1; a
change to what a file kind, a route, or an existing diagnostic code means bumps it. A construct version 1 does not know
is reported, never silently upgraded to a later version's behavior.

The contract types live in `src/contracts/docsify.ts` and are type-only. The package entry stays `version` only and the
public subpaths stay `.`, `./contracts`, `./reports`, and `./package.json`. The importer is not a package subpath: its
public interface is the command `mizzen import docsify <dir> [--out <folder>]`, and its result is the mapping record
the command writes.

## Input

The command accepts one folder and reads:

| Path | Kind | Treatment |
| --- | --- | --- |
| `index.html` | config | `window.$docsify` is scanned as an object literal, never executed. |
| `*.md`, `*.markdown` | content | The page keeps its route as a static page; a `.markdown` file becomes `.md`. |
| the configured sidebar, cover, or navbar | unsupported | Merged into the generated navigation or the home page. |
| another `_sidebar.md`, `_navbar.md`, or `_coverpage.md` | unsupported | A folder-level Docsify file is selected per route; a person must merge it. |
| any other `.html`/`.htm` | unsupported | HTML page; convert it to Markdown by hand. |
| known static extensions | asset | Copied unchanged to the same path. |
| anything else | unsupported | Reported with the reason; nothing is guessed. |

A source without `index.html` is an error and imports no page, because the shell is the only place the homepage and
router mode are written. A shell without `window.$docsify = { … }` is an error at line 1; a malformed literal is an
error at the token that could not be read.

## Routes

| Source | Destination | URL |
| --- | --- | --- |
| the configured `homepage` (`README.md` by default) | `index.md` | `/` |
| `guide/README.md`, `guide/index.md` | `guide/index.md` | `/guide/` |
| `guide/install.md` | `guide/install.md` | `/guide/install/` |

The import writes path URLs for both router modes: a hash route `#/guide/install` and a history route `/guide/install`
name the same page. A Markdown hash-route link `[label](#/guide/install)` is rewritten to the path of the page it names;
a hash route no page answers at is reported at its line and left as written. Script tags and stylesheets in
`index.html` are not carried: the destination theme owns the shell.

## Shell settings

| Key | State | Effect |
| --- | --- | --- |
| `name` | supported | The generated `title`. |
| `homepage` | supported | The file that answers at `/`. |
| `loadSidebar` | supported | `true` reads `_sidebar.md`; a string names the file. |
| `coverpage` | supported | `true` reads `_coverpage.md`; a string names the file. |
| `loadNavbar` | supported | `true` reads `_navbar.md`; a string names the file. |
| `routerMode` | supported | `hash` or `history`; both become path URLs. |
| `basePath` | supported | The pages keep the route; the fetch prefix has no static equivalent. |
| `alias` | supported | A plain `/old: /new` pair becomes a config redirect when `/new` names an imported page. |
| `plugins` | unsupported | Every entry is reported; a plugin's content needs a person. |
| any other key | unsupported | Reported at its line with the reason. |

A configured homepage, sidebar, navbar, or cover the source does not hold is an error at the setting's line. The
generated `mizzen.yml` carries the title and every resolved alias as `redirects`.

## Sidebar and navbar

`_sidebar.md` becomes the `docs` navigation list and `_navbar.md` the `main` list in `_data/navigation.yml`. A list item
keeps its order; a nested list becomes one level of children; a group deeper than one level is flattened in place. An
external link is kept as written. An internal link is resolved to the imported page's URL; a link no page answers at is
reported and left out.

A Docsify construct the navigation cannot carry is reported at its line:

- the `:ignore` link title, because a static navigation keeps the entry with its target;
- a `{docsify-ignore}` marker, which is removed so it never renders;
- a heading or other non-list content, which a person must place;
- a group title written as a link, whose own target is not kept once it becomes a group;
- an item with no link.

## Cover

When `coverpage` is on, `_coverpage.md` is converted and merged above the home page's content, where Docsify renders it.
A line that is only an image is reported: Docsify paints it as the cover background, while the import keeps it inline.
The merged home page is marked `approximate` with a block at line 1.

## Plugins and Vue

Docsify plugins are browser code. Every `plugins` entry and every plugin `<script src>` is reported at its line with
its name, and no plugin content is invented.

Docsify renders pages with Vue. A `{{ … }}` interpolation and a `v-if`, `v-for`, `v-model`, or other `v-` directive are
reported at their line and left exactly as written, so a person can render or replace them. Fenced code and inline
code are samples, not templates, and are not reported. A `{docsify-ignore}` or `{docsify-ignore-all}` marker is reported
and removed, because Docsify uses it to hide content from the sidebar and a static page would otherwise render it.

## Diagnostics

Every finding carries the source path and a 1-based inclusive span. A warning leaves the content readable and makes its
block `approximate`; an error stops the import from writing.

| Code | Severity | Reported at | When |
| --- | --- | --- | --- |
| `docsify.config-missing` | error | `index.html:1` | the source holds no shell, or the shell has no `window.$docsify` object |
| `docsify.config-invalid` | error | the unreadable token | the configuration is not a readable object literal |
| `docsify.config-path` | error | the setting's line | a configured file is outside the source or missing |
| `docsify.homepage` | error | the `homepage` line | the configured home page is not in the source |
| `docsify.setting` | warning | the key's line | a shell key has no import equivalent |
| `docsify.plugin` | warning | the plugin's line | a plugin runs in the browser |
| `docsify.alias` | warning | the alias's line | an alias is not a plain route, or its target names no imported page |
| `docsify.directive` | warning | the marker's column | a `{docsify-ignore}` marker is removed |
| `docsify.vue` | warning | the expression's column | a Vue interpolation or directive runs in the browser |
| `docsify.route` | warning | the link's column | a `#/…` route names no imported page |
| `docsify.cover` | warning | the image's line | a cover image is a background in Docsify |
| `docsify.nav` | warning | the entry's line | sidebar content has no navigation equivalent |
| `docsify.nav-group` | warning | the group link's line | a group replaces the link's own target |
| `docsify.nav-link` | warning | the link's line | a sidebar link names no imported page |
| `docsify.sidebar-directive` | warning | the directive's line | a `:ignore` title or an ignore marker is not carried |

An unsupported file is reported once in the mapping with its reason; it is not a separate diagnostic.

## Output

The command prints the existing report: the mapping per file, accuracy and coverage, then every manual item and the
counts. With `--out`, the generated project holds `mizzen.yml`, `_data/navigation.yml` when the source declared a
sidebar or navbar, the pages at their destinations with hash routes rewritten, the copied assets, and
`.mizzen-import.json` with the mapping, accuracy, and coverage.

## Determinism

Input files are visited in code-point order, shell keys in file order, sidebar entries in file order, and diagnostics in
conversion order. No map iteration decides an output order: redirect keys and navigation lists are sorted or written in
declaration order. Two imports of one folder produce byte-identical output; no clock, environment value, absolute path,
or network read decides anything.

## Fixture and expected results

`test/fixtures/verified-change/docsify-import/` is the representative source:

| Fixture | Expected |
| --- | --- |
| `index.html` | the title, homepage, sidebar, cover, navbar, hash mode, one plain alias, one regex alias, two plugins, and a plugin script. |
| `README.md` | the home page, an ignore marker, a relative page link, a resolvable hash route, and a hash route with no page. |
| `_coverpage.md` | a background image and an ignore marker, merged above the home page. |
| `_sidebar.md` | the `docs` list: a home link, a group with one resolvable child, a missing child, an external link, a `:ignore` link, and a missing link. |
| `_navbar.md` | the `main` list with an internal and an external link. |
| `guide/README.md` | `/guide/`, with relative links to its two pages. |
| `guide/install.md` | `/guide/install/`, with a Vue interpolation and a Vue directive, and a fenced Vue sample that is not reported. |
| `guide/advanced.md` | `/guide/advanced/`, with a hash route in inline code that stays a sample. |
| `guide/_sidebar.md` | a folder-level sidebar with no destination. |
| `_media/orbit.svg` | an image copied unchanged. |
| `legacy.html` | an HTML page with no destination. |

`expected.json` is the checked-in result the contract test pins and the importer test reproduces.
`test/docsify-import-contract.test.ts` checks it against this note. `test/import-docsify/` covers the shell parser,
route mapping, sidebar and navbar conversion, directives, aliases, deterministic output, and a real build.
`test/verified-change/docsify-import.test.ts` is case `acc-030-docsify-import`: it compiles the package into a temporary
folder, symlinks `node_modules` and `schema`, imports the compiled importer and build stages, and checks the same
routes, navigation, redirect, manual items, and byte-identical output. An absent or unexecuted case fails the release
gate.

## Conformance

A producer conforms when the mapping it builds from the fixture is byte-identical to `expected.json`, when `/`,
`/guide/`, `/guide/install/`, and `/guide/advanced/` answer where Docsify answered, when `/start` redirects to
`/guide/install/`, when the `docs` and `main` lists hold the sidebar and navbar order, and when the plugin, alias, Vue,
directive, cover, and missing-route items are visible manual items. Registering this scenario in the release ledger
happens with the release epic, which owns `release/scope.json`; this note and the acceptance test are the ledger
evidence until then.
