# Hosting Configuration Import

Preview a Netlify (`netlify.toml`) or Vercel (`vercel.json`) hosting configuration without deploying and translate supported build, base, header, and redirect settings into a public Mizzen `mizzen.yml` configuration:

```sh
mizzen import hosting netlify.toml --from netlify --base /docs
mizzen import hosting vercel.json --from vercel --out mizzen.yml
```

`--from` selects `netlify` or `vercel` (when omitted, `netlify.toml` and `vercel.json` are inferred from the filename). The command always previews as JSON. With `--out <file>` it writes a **new** `mizzen.yml` when there are no error diagnostics; it never reads the network, overwrites an existing file, or modifies the source file. Exit codes: `0` when no error diagnostics are emitted (semantic-difference warnings still allow `--out`), `1` when error diagnostics block clean translation (no file written), `2` on bad arguments or I/O failure.

## Version 1 contract

The installed `@velella/mizzen/hosting-config` entry exports `previewHostingConfig({ from, file, text, base? })`, and `@velella/mizzen/contracts` exports `HOSTING_CONFIG_IMPORT_VERSION` (`1`) and the TypeScript contract types.

`previewHostingConfig` is pure and deterministic:

- `format`: `1`
- `provider`: `"netlify"` or `"vercel"`
- `source`: repository-relative source label (`file`)
- `settings`: parsed `build`, `base`, `headers`, and `redirects` summary with 1-based `SourcePos` spans
- `config`: translated Mizzen config fields (`source?`, `base?`, `redirects`)
- `semanticDifferences`: ordered list of host-specific semantic differences at the relevant `SourcePos`
- `output`: `{ path: "mizzen.yml", contents }` — deterministic UTF-8 YAML with LF line endings, no timestamps, and code-point-sorted `redirects` keys
- `diagnostics`: positioned `hosting-config.*` findings sorted by `(line, column, id)`
- `accuracy`: standard import accuracy report (`full`, `approximate`, `manual`)

## Compatibility boundary and semantic differences

| Setting group | Netlify (`netlify.toml`) | Vercel (`vercel.json`) | Mizzen `mizzen.yml` & semantic difference |
| --- | --- | --- | --- |
| Build | `[build]` (`base`, `publish`, `command`) | `buildCommand`, `outputDirectory`, `framework`, `installCommand`, `devCommand` | `build.base` maps to `source` (filesystem root, not URL `base`). `publish` / `outputDirectory` and `command` / `buildCommand` have no `mizzen.yml` keys (`mizzen build --out <dir>`). |
| Base | `base` option (`--base`) | `base` option (`--base`) | Sets `base` in `mizzen.yml` (must be `""` or `/segment` without a trailing slash). |
| Headers | `[[headers]]` (`for`, `[headers.values]`) | `headers` (`source`, `headers` array) | `mizzen.yml` does not configure arbitrary response headers (`api.headers: true` only emits `/api/*` `_headers`); reported as a semantic difference at each rule. |
| Redirects | `[[redirects]]` (`from`, `to`, `status`, `force`) | `redirects` (`source`, `destination`, `permanent`, `statusCode`) | Literal paths translate to `redirects` in `mizzen.yml`. Mizzen emits static HTML redirects (no HTTP status codes, no asset shadowing, no query merging); wildcards, splats, conditions, and `status = 200` rewrites are reported as `hosting-config.unsupported-rule`. |

Unsupported top-level sections (`[context.*]`, `[[plugins]]`, `[[edge_functions]]`, `[functions]`, `rewrites`, `crons`, `regions`) and malformed TOML/JSON are reported with positioned `hosting-config.*` diagnostics (`hosting-config.invalid-toml`, `hosting-config.invalid-json`, `hosting-config.invalid-base`, `hosting-config.unsupported-setting`, `hosting-config.unsupported-rule`, `hosting-config.shadowed-rule`, `hosting-config.semantic-difference`).

References: [Netlify file-based configuration](https://docs.netlify.com/build/configure-builds/file-based-configuration/) and [Vercel project configuration](https://vercel.com/docs/project-configuration).

## Release acceptance

`acc-030-hosting-config-import` in `release/scope.json` runs this public scenario from the candidate and published package. It loads Netlify and Vercel fixture configurations, verifies that the translated `mizzen.yml` builds offline with `mizzen build` and emits static redirect pages, and verifies that host-specific semantic differences and unsupported settings appear at their exact source positions.
