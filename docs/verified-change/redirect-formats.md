# Redirect format interoperability

Preview a Netlify `_redirects`, Vercel `vercel.json`, or Cloudflare Pages `_redirects` and generate a compatible redirect-only file:

```sh
mizzen import redirects _redirects --from netlify --to vercel --base /docs --origin https://docs.example.org
mizzen import redirects _redirects --from netlify --to vercel --base /docs --out redirect-preview.json
```

`--from` and `--to` are required (`netlify`, `vercel`, or `cloudflare`); choose the same format to preview a native round trip. The command always previews as JSON. With `--out <file>` it also creates a **new** file if the report is clean. It never writes the source, overwrites an existing file, merges into an existing Vercel config, or reads deployment settings or assets. Exit codes: `0` clean, `1` manual findings (no file written), `2` bad command-line arguments or I/O failure. Review the full report before deploying any subset.

## Version 1 report

The installed `@velella/mizzen/redirect-formats` entry exports `previewRedirectFormats({ from, to, file, text, base?, origin? })`. Types are available from `@velella/mizzen/contracts`. The function is pure and uses the supplied `file` as its repository-relative source label. Its result, also printed by the CLI, has `format: 1`, `rules`, `output: { path, contents }`, `diagnostics`, and the standard import `accuracy` summary. Rules carry `source`, `destination`, numeric `status`, query and asset behavior, and `pos`. `output` is deterministic UTF-8 with LF line endings, no timestamps, and retained source order. It is a preview of the compatible subset even when there are diagnostics. A diagnostic is a manual migration finding, with a stable `redirect-format.*` ID and inclusive, 1-based file/line/column spans. Unsupported text rules point to the whole non-comment rule; JSON rules point to the object; unsupported settings point to their key. Rejected rules remain visible as findings rather than as deployable output.

The optional `base` is empty or a literal root-relative path without a final slash. It is prepended once, on whole path segments, to sources and root-relative destination **paths**; query and fragment suffixes are preserved. Absolute HTTPS destinations are preserved as written. `origin` is optional and specifies the canonical site origin (no terminating slash); it lets the cycle check recognize same-origin absolute destinations. Without it, absolute targets are treated as off-site. The checker follows literal first-match rules independently of query and fragment, rejects self-loops, cycles and paths into them, and does not flatten chains.

## Compatibility boundary

| Format | Rule syntax | Status | Query behavior | Static assets |
| --- | --- | --- | --- | --- |
| Netlify | `_redirects` text | `301` (default), `302` | Forward incoming query without a fixed destination query; fixed destination queries stay Netlify-native | `!` overrides matching static assets; unforced rules stay Netlify-only |
| Vercel | `redirects` array in `vercel.json` | `301`, `302`, `303`, `307`, `308`; `permanent` defaults to `true` (`308`) | Forwards incoming query, combining with fixed destination parameters | Redirect rules take precedence |
| Cloudflare Pages | `_redirects` text | `301`, `302` (default), `303`, `307`, `308` | Forwards incoming query only when the destination does not supply one | Static asset redirects take precedence; Pages Functions are outside this contract |

Version 1 accepts unconditional literal paths made of ASCII letters, digits, `.`, `_`, `~`, `-`, and `/`, with neither dot segments nor empty interior segments. Destinations can include literal query strings and fragments. This contract covers those canonical paths; provider URL normalization, such as Netlify's matching with or without a trailing slash, still applies. A duplicate effective source is a manual finding; the preview retains the first compatible claim, never promotes a later claim over a parsed preceding one, and does not sort rules. Unsupported patterns, placeholders, source query matches, conditions, rewrites, proxies, and Vercel settings outside `redirects` and `$schema` are manual findings. Netlify TOML, Cloudflare Bulk Redirects, and Vercel routing files other than `vercel.json` are outside this boundary. Cross-format conversions that cannot preserve status, asset precedence, or query behavior are reported instead of approximated.

References: [Netlify redirect options](https://docs.netlify.com/manage/routing/redirects/redirect-options/), [Vercel configuration redirects](https://vercel.com/docs/routing/redirects/configuration-redirects), and [Cloudflare Pages redirects](https://developers.cloudflare.com/pages/configuration/redirects/).

## Release acceptance

`acc-030-redirect-formats` in `release/scope.json` runs this public scenario from the candidate and published package. The fixture compares two portable destinations through Netlify → Vercel → Cloudflare Pages → Netlify, including the deployment base, an explicit fragment, and retained rule order. A native preview preserves the fixed query; the cross-format preview reports it as incompatible. The mixed fixture yields nine positioned manual findings (shadowing, query and asset incompatibilities, cycle members and an incoming rule, and unsupported syntax) and does not write the requested output. The acceptance summary records the matching destinations and findings count.
