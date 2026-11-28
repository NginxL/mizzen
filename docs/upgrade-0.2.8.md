# Contract changes and upgrade steps for 0.2.8

`0.2.8` adds a compiled tool module for a page, control over the table of contents, social image templates a theme can
ship, theme contract version numbers, and a few gaps closed for data sites. An existing `0.2.7` site needs no content
migration: every new key is optional, and a site that sets none of them writes the same files as before. The one
output difference a `0.2.7` site can see is the redirect page, described last. The compatibility check against the
published `0.2.7` package is recorded in `fixtures/compat-0.2.7/README.md`.

Each change below names the acceptance case that proves it in `release/scope.json`.

## The object form of `tool:` (`acc-tool-island`)

- **Config:** `tool` in page front matter, in `schema/front-matter.schema.json`.
- **Migration:** none. `tool: some/file.js` as a string keeps its `0.2.7` meaning: that one file is copied under the
  same path and nothing is compiled. Use the object form to have the build compile a module for the browser.
- **Example:**

```yaml
tool:
  module: tool/word-stats.ts
  data:
    - tool/stop-words.json
  network: false
  maxBytes: 262144
```

- **Result:** a layout receives a `tool` prop (`ToolIsland`) with the entry module URL, each data file's URL, `network`,
  and `contractVersion`. A page without the object form gets no prop. The module's result is described by the new
  `schema/tool-result.schema.json`. See [Tool island](../site/tool-island.md).

## `mizzen tool check` (`acc-tool-island`)

- **CLI:** a new command, `mizzen tool check <module>`, with `--input <kind>=<file>`, `--data`, `--root`, `--network`,
  `--timeout`, and `--format text|json`. Existing commands and flags are unchanged.
- **Example:**

```sh
npx mizzen tool check tool/word-stats.ts --root . --data . --input paste=notes.txt
```

- **Exit code:** 0 when every check passes, 1 when one fails, 2 for a bad command line.

## The table of contents flag and keys (`acc-toc-flags`)

- **Config:** `toc: { min, max }` in `mizzen.yml` (`schema/config.schema.json`); `toc: false` or `toc: { min, max }` in
  page front matter (`schema/front-matter.schema.json`). **Markdown:** `{.no-toc}` at the end of a heading.
- **Output:** `page.toc` (`false`, or `{ min, max }`) and `headings[n].toc` (`false`) in a page's `index.json`
  (`schema/page-json.schema.json`), written only where used. A page that sets nothing writes the same JSON as before.
- **Migration:** none. The default stays levels 2 to 3. A level outside 1 to 6, or `min` above `max`, is the error
  `toc.range`; an unknown heading flag is `toc.flag`.
- **Example:**

```yaml
# mizzen.yml
toc:
  min: 2
  max: 4
```

```markdown
## Internal notes {.no-toc}
```

See [Table of contents control](../site/toc.md).

## Social image templates and tokens from a theme (`acc-social-theme-template`)

- **Theme manifest:** `social` with `templates` and `resolve(options)`, which returns `tokens` and `fonts`. The types
  are `ThemeSocial` and `ThemeSocialResolved` in `@velella/mizzen/contracts`; `OutputThemeSocial` types what the
  `social-images` output reads.
- **Output:** the `social-images` output looks in the site's `_templates/social/` and then the theme's folder, fills
  `token(<name>)` in attribute values, loads the theme's fonts after the site's, and uses the theme's `default.svg` when
  `social` names no template.
- **Migration:** none. A site that ships its own template, or a theme that ships none, draws the same images as `0.2.7`.
- **Example:**

```yaml
social: {}
theme:
  options:
    preset: warm
```

See [Social images from a theme](../site/social-images.md).

## Contract version numbers (`acc-contract-version`)

- **Export:** `@velella/mizzen/contracts` now exports `THEME_CONTRACT_MAJOR`, `THEME_CONTRACT_MINOR` (1 and 1), and
  `TOOL_CONTRACT_VERSION` as values. The contracts entry was type-only before; a consumer that read it as types still
  works.
- **Manifest:** a theme may declare `contract: { major, minMinor? }`. A different major, or a `minMinor` above the
  engine's minor, is `theme.contract-unsupported`; strings and other non-integers are `registry.invalid-manifest`. A
  theme that declares nothing is not checked.
- **Example:**

```ts
import { THEME_CONTRACT_MAJOR, THEME_CONTRACT_MINOR } from "@velella/mizzen/contracts";

export const theme = { name: "my-theme", folders: ["layouts"], contract: { major: THEME_CONTRACT_MAJOR, minMinor: 1 } };
console.log(THEME_CONTRACT_MINOR); // 1
```

See [Theme contract versions](../site/theme-contract.md).

## `records` on local and npm sources, and a list `source` (`acc-org-site-gaps`)

- **Config:** `records` in a collection, in `schema/config.schema.json`, now also applies to a local or `npm:` JSON or
  YAML source, not only to an `https://` JSON API: it is a dot path to a list or to a mapping of id to record. `source`
  may be a list of local or `npm:` files that read as one collection; ids must be unique across the files.
- **Migration:** none. A single-string `source` and a collection without `records` behave as before.
- **Example:**

```yaml
collections:
  rules:
    source: [_data/rules-a.yml, _data/rules-b.yml]
    records: rules
    id: slug
    permalink: /rules/{slug}/
```

See [Collections](../site/data/collections.md).

## Redirect forwarding (`acc-org-site-gaps`)

- **Output:** a redirect page written for `redirects:` now carries one script that appends the old address's query string
  and fragment to the target, so `/old/?q=a#top` lands on `/new/?q=a#top`. A target's own fragment wins, and a target with
  a query joins the old one with `&`. A reader without JavaScript still reaches the bare target through the meta refresh
  and the plain link.
- **Migration:** none for the site. A redirect page's bytes differ from `0.2.7`; its target, canonical link, meta refresh,
  and the `_redirects` file are unchanged.
- **Example:** with `redirects: { /legacy.html: /releases/ }`, a visit to `/legacy.html?q=node#top` ends on
  `/releases/?q=node#top`.

## The data benchmark (`acc-benchmark`)

The data benchmark gate now uses CPU time, and its results are published from data. This changes CI and the
[performance page](../site/performance.md), not a site's output.

## Check the upgrade

```sh
npm install --save-dev @velella/mizzen@0.2.8
npx mizzen check .
npx mizzen build . --out dist
npx mizzen verify dist
```
