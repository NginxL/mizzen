# Translation review status

Mizzen binds a translation review to the source document the translator actually read. Editing that source makes the
review stale on the next read, including when a reader sees the stale translation as a locale fallback.

## Preview and record a review

Configure `lang` as the primary locale and `languages` as the locales to inventory. Pages share a group by
`translation_key`, or by their URL with the base and language prefix removed. A version directory (`v1`, `v2.1`, etc.)
under the configured source root is a separate scope, even if the key is reused. For a localized page inside a
version directory, use explicit `lang` and `translation_key` when its locale does not appear at the start of the path.

Run `mizzen surface <site> --json` and find the group's `source.sha256` in `translationReview`. The preview reads the
source without building or writing output. Set the following in the translation's own front matter once that revision
has been reviewed:

```yaml
translation_key: lantern
translation_review:
  source_sha256: 54999aac1b2790ac8fc967b4f21c27508f74a4a14cf1066e8b947cc0a0061e40
  status: reviewed
```

`status: pending` records a revision without approving it. Only the page's own `translation_review` counts; values
from defaults are ignored. The hash is SHA-256 of the UTF-8 Markdown source, including front matter, with the leading
BOM removed and CRLF normalized to LF. It does not cover the contents of included files, rendered HTML, or data used
by the page. Git history, the checkout path, and the clock do not affect this report. The hash is a revision marker;
the review declaration is an author's statement, not a signed approval.

## Outputs and compatibility

`mizzen build` writes `translation-review.json` under the existing `translations` output switch. `mizzen surface
<site> --json` and (when configured) `surface.json` expose the same report under `translationReview`. The report is
absent on sites without configured languages or documentation rows. It contains `format: 1`, `records`,
and `problems`. `TRANSLATION_REVIEW_VERSION` and the report types are exported from `@velella/mizzen/contracts`.
[`schema/surface-report.schema.json`](../../schema/surface-report.schema.json) defines the nested report, which is also
the shape of the standalone file. Additive fields may extend format 1; changes to the hash or state semantics require
a new format.

Each row has `id`, documentation `version` (`null` for current), and the requested `lang`. `status` describes how the
page resolves: `source`, `translation`, `fallback`, or `missing`. `source` identifies the primary-language page and
`resolved` identifies the page the reader gets. Each reference contains `url`, `lang`, repository-relative `pos`,
and `sha256` where supported. A missing reference is omitted. No reviewed source from another documentation version
is substituted. As in normal locale resolution, a missing locale tries a shorter tag before the fallback list from
`_data/languages.yml`. The fallback list controls selection, never which page is the revision baseline.

`review` describes the **resolved** page, including when `status` is `fallback`:

| State | Reason | Meaning |
| --- | --- | --- |
| `source` | `source-page` | The resolved page is the source itself. |
| `verified` | `source-matches` | A `reviewed` declaration matches the current source hash. |
| `stale` | `source-changed` | The declared hash differs from the current source hash. |
| `missing` | `no-page`, `no-review` | No page resolves, or a translation has no review declaration. |
| `unknown` | `pending`, `no-source`, `unsupported-page`, `unsupported-source` | No approval exists for this revision, or a hash cannot be compared. |
| `invalid` | `invalid-declaration` | The declaration is malformed or attached to the primary source. |

A well-formed declaration is carried in `review.declared` on the translation, including stale and pending reviews.
Rows are sorted by version (current first, then code-point order), group id, and locale. Canonical version aliases
and generated record copies containing fallback text do not make additional rows. Normal audience filtering applies.
The legacy `translations.json` keeps its array and four status values. Conclusive hash reviews take precedence on
exact locales; other legacy rows keep their date-based behavior. A legacy `fallback` stays `fallback` regardless of
the review state of the page selected; clients that need both facts read `translation-review.json`.

## Positioned diagnostics and migration

- `translation-review.invalid` is a warning at the `translation_review` key (or the start of the file if the key's
  span cannot be located). The entry is `invalid`; it is never considered approved.
- `translation-review.unsupported` is a warning at the page's source. Raw HTML docs, generated/list content, and
  Markdown containing restricted blocks have no publishable hash. References can still show the resolved locale,
  with review state `unknown`. Apps and assets are outside the document inventory.

`mizzen import docusaurus <source>` previews migration without writing. In a single docs section, localized Markdown
under the standard `i18n/<locale>/docusaurus-plugin-content-docs/current/` path is carried to the corresponding locale
directory. When Docusaurus supplies no source revision approval, `import.translation-review-unverified` reports the
localized page and Mizzen does not generate a review. `import.translation-catalog-unsupported` reports UI message
catalogs at the first line, since these messages cannot be matched to a documentation source revision. Both findings
are included in the existing migration accuracy report; unsupported catalogs are not copied.

## Release evidence

`release/scope.json` requires `acc-030-translation-review`. The case builds the original fixture, modifies only the
English source, and builds again. It checks the read-only source preview against the built report, compares bytes
after moving the checkout and converting the source to CRLF, and verifies the migration diagnostics. The observed
rows and positions are checked in under
[`test/fixtures/verified-change/translation-review/`](../../test/fixtures/verified-change/translation-review/):

```text
fr: verified → stale; fr-CA: fallback to fr (stale); malformed review: fr/lantern.md:3:1
```

The `v1` record falls back to its own English source before and after the edit. The installed-package smoke test and
release acceptance gate run the same case against the packaged CLI. A missing or unselected case fails scope validation.
