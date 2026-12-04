# Published Lateen and consumer-host check for 0.2.9

The renderer payload was exercised with the published theme, not a local checkout. The candidate tarball was built from
this tree, installed beside `@velella/mizzen@0.2.8` (the compatibility baseline) and `@velella/lateen@0.2.8` (the
published theme), and the same site was built with the baseline and with the candidate. The result:

```text
theme @velella/lateen@0.2.8: canonical, base assets, Mermaid, and redirects keep the base
@velella/mizzen@0.2.8 vs <candidate>: 0 missing, 0 changed, 0 added, 0 canonical,
redirects same, 0 sitemap; urls 0 page, 0 record; config 0;
cli -0/+5 commands; contracts -0/+297 types
```

| Claim | Evidence | Result |
| --- | --- | --- |
| The published theme builds the candidate's renderer payload | `scripts/release-compat.ts --theme @velella/lateen@0.2.8` installs the candidate and the published theme, builds the compatibility site, and checks at most one canonical per page, theme assets under the base path, an inline Mermaid SVG, the hreflang set, and redirect destinations under the base. | pass |
| An existing site keeps its output | The same run compares 197 files, 33 canonical links, two redirect rules, and 31 sitemap URLs with the published `@velella/mizzen@0.2.8` package. | pass, no difference |
| The theme contract is compatible | `@velella/mizzen/contracts` keeps major `1` and reports minor `8`; every new renderer field is additive, so a `0.2.8` theme that ignores it builds the same pages. | pass |
| The consumer surface is still exported | The package export map, HTTP client descriptor, and page, search, and proof reports keep their versions; CLI commands and options are only added. | pass |
| Host adapters are exercised by consumers | `docs/acceptance-ledger-0.2.9.md` links the deploy-preview, private-docs, playground, and interactive-example features to their committed harnesses; the release comparison runs the published theme as the consumer. | pass |

CI keeps its pinned theme checkout for the hermetic test suite; the release workflow's `release-compat` step is the
published-theme harness. `test/release-lateen-0.2.9.test.ts` checks this record against the committed contract surface
and the release workflow so the claim cannot drift.

Reproduce:

```sh
npm pack --pack-destination "$RUNNER_TEMP/dist"
node scripts/release-compat.ts \
  --candidate "$RUNNER_TEMP"/dist/velella-mizzen-*.tgz \
  --baseline @velella/mizzen@0.2.8 \
  --theme @velella/lateen@0.2.8
```
