# 0.2.7 compatibility baseline

`baseline.json` records the output of the published `@velella/mizzen@0.2.7` for the compatibility site in
`../compat-0.2.4/site`, built with the fixed test theme in `../compat-0.2/theme`: every public file's SHA-256, each HTML
page's canonical link, the `_redirects` file, and the sitemap URLs. `../compat-0.2.7-tool-social/` does the same for a
small site that uses the string form of `tool:` and a site-only social image template.

```sh
node scripts/release-compat.ts --baseline @velella/mizzen@0.2.7 \
  --write-baseline fixtures/compat-0.2.7/baseline.json
node scripts/release-compat.ts --baseline @velella/mizzen@0.2.7 --fixture fixtures/compat-0.2.7-tool-social \
  --write-baseline fixtures/compat-0.2.7-tool-social/baseline.json
```

`test/compat-0.2.7.test.ts` builds both sites from this checkout and compares every byte. The release workflow installs
the published `0.2.7` package beside the candidate tarball and compares them live. Do not regenerate a baseline to make
a test pass: a reviewed difference gets a reason here and an entry in `intended.json` first. A changed file passes the
release comparison only when `intended.json` names it with a reason, and the report lists each one.

## Intended differences in public output

| File | Difference | Reason |
| --- | --- | --- |
| `legacy.html`, `old-guide/index.html` | The redirect page carries a script that appends the old address's query string and fragment to the target. | Redirect forwarding. The meta refresh, the target, the canonical link, and the `_redirects` file are unchanged. |

Nothing else in the 197 files, the 33 canonical links, the redirects, or the 31 sitemap URLs differs, and the site's
effective configuration is identical.

## Intended differences the report lists

| Section | Difference | Reason |
| --- | --- | --- |
| CLI commands | Added: `tool check`. | Checks a page's tool module without a browser. |
| CLI `--help` probe | The help text changed. | It lists `tool`. |
| Schemas | Added: `tool-result.schema.json`. Changed: `config.schema.json` (`toc`; a list for a collection `source`; `records` on local and npm sources), `front-matter.schema.json` (`toc`, the object form of `tool`), `page-json.schema.json` (optional `toc` on a page and on a heading). | Every new key is optional. A page that sets none of them writes the same bytes. |
| Contract types | Added: `OutputThemeSocial`, `ThemeSocial`, `ThemeSocialResolved`, `TocConfig`, `ToolContext`, `ToolDownload`, `ToolGroup`, `ToolInput`, `ToolInputKind`, `ToolIsland`, `ToolModule`, `ToolResult`, `ToolStatus`, `ToolSummaryItem`. None removed. | Social templates, the TOC flag, and the tool island. |
| Contract exports | `THEME_CONTRACT_MAJOR`, `THEME_CONTRACT_MINOR`, and `TOOL_CONTRACT_VERSION` are exported as values from the contracts entry. | The version numbers a theme or tool author checks. The export map keys did not change. |

The string form of `tool:` copies one file under the same path, and a site-only social template draws the same
images, as in `0.2.7`: the second fixture's 47 files match byte for byte.
