---
title: Table of contents control
description: Leave a heading out of the table of contents with a flag, set which heading levels a page lists, turn the table off, and read the fields a theme gets.
layout: doc
permalink: /toc/
---

The engine does not draw a table of contents; the theme does. What the engine does is decide, for every page, which headings belong in one and at which levels, and hand that to the theme as data. Three controls shape it: a flag on a heading, a `toc` key on a page, and a `toc` key in `mizzen.yml`.

## Leave a heading out

End a heading with `{.no-toc}`:

```markdown
## Internal notes {.no-toc}
```

The heading keeps its anchor and its place in the page, and the braces never reach the HTML or the Markdown twin. Only that heading is excluded; the headings under it are not. The flag combines with an id in either order, `{#notes .no-toc}` or `{.no-toc #notes}`.

An unknown flag, such as `{.hide}`, is not removed. The whole block stays as text in the heading and the build reports `toc.flag` at the heading, so a typo is visible.

## Set the levels a page lists

A table lists levels 2 and 3 unless something says otherwise. A page changes that in its front matter:

```yaml
toc:
  min: 2
  max: 4
```

Give `min`, `max`, or both; the one you leave out keeps its default. `toc: false` turns the table off for that page.

## Set the default for the site

The same key in `mizzen.yml` changes the default of every page, including generated pages such as data records, the API reference, the blog, and reports:

```yaml
toc:
  min: 2
  max: 5
```

A page's own `toc` still wins over the site's.

| Where | Value | Effect |
| --- | --- | --- |
| Nowhere | | Levels 2 to 3. |
| `mizzen.yml` | `{ min, max }` | The default levels of every page. |
| Front matter | `{ min, max }` | The levels of this page; a missing key falls back to the site. |
| Front matter | `false` | No table of contents on this page. |

A level is an integer from 1 to 6, and `min` may not be above `max`. A value outside that is the error `toc.range`, reported at the key, in `mizzen.yml` or in the page; the page then keeps the default it would have had.

## What a theme reads

A layout gets two fields from the page model:

- Mizzen sets `page.toc` to `false` or to a resolved `{ min, max }` range. For a page supplied without `toc`, use levels 2 and 3.
- `page.headings[n].toc` is `false` on a heading excluded with `{.no-toc}`, and absent on every other heading.

A theme lists a heading when the page's `toc` is not `false`, the heading's `toc` is not `false`, and its `depth` is from `min` to `max`. Nothing else is needed: the engine has already applied the page, site, and flag rules.

## In page JSON and the MCP tool

The `index.json` of a page writes `toc: false` on an excluded heading only, and a page-level `toc` only when the range is not 2 to 3. A page that uses none of the controls has the same bytes as before. The MCP `get_page` tool returns the same two fields under the same rule, with a heading's `level` and `id` unchanged.

A theme that wants to test against the contract can use the fixture in `test/toc/fixtures/`: a small site and the expected model of each of its pages, including the heading ids a table lists.
