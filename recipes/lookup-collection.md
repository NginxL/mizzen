# A lookup over many records

Hundreds of records from several files become one collection with a page, a JSON file, and a `.html` alias for each
record, search filters, and a list page that is split by a field. The fixture is `fixtures/org-pages/`; every snippet
is copied from it, and `test/org-pages/recipes.test.ts` fails when a snippet drifts from the fixture.

## Data layout

Each registry file holds an array under one key, and each item has an `id`. The ids are unique across the files:

```json file=_data/registry/npm.json
  "registry": "registry-a",
  "rules": [
    {
      "id": "adv-0001",
```

A record may list its own aliases, such as an old `.html` address:

```json file=_data/registry/npm.json
      "aliases": [
        "/rules/adv-0001.html"
      ]
```

## Config

`source` takes a list of local or `npm:` files, and `records` names the array in each. One collection comes out, and
each record keeps the file and line it came from. An id in two files is `data.duplicate-id`, naming both places.

```yaml file=mizzen.yml
  rules:
    source: [_data/registry/npm.json, _data/registry/more.json]
    records: rules
    template: _templates/rule.md
    permalink: /rules/{id}/
    aliases: aliases
    dates: [reviewed]
    search:
      meta: [ecosystem, severity]
      filters: [ecosystem, event, severity]
    seo:
      lastmod: reviewed
```

- `aliases` turns each listed address into a redirect page to the record.
- `search.filters` writes the facet counts the search page reads.
- `seo.lastmod` makes the sitemap's `lastmod` the record's review date.

An old address of a whole page is a config redirect:

```yaml file=mizzen.yml
redirects:
  /lookup.html: /rules/
```

## Page source

The list page splits by a field. `expand` writes one page per value of `ecosystem`, each paged by `perPage`:

```md file=rules.md
list:
  collection: rules
  sort: [id]
  perPage: 100
  fields: [id, ecosystem, event, severity, package]
  expand:
    field: ecosystem
    permalink: "/rules/ecosystem/{value|slug}/"
    title: "{value} advisories"
```

## Query strings and the meta refresh

A redirect page forwards with a `<meta http-equiv="refresh">` to the target, and that tag cannot carry the visitor's
query string or fragment: with scripts off, `/lookup.html?q=left-pad#top` lands on `/rules/`. The page also runs a
short script that appends the query and the fragment, so a browser with scripts on keeps them. A static host that
needs the query kept for every visitor has to redirect on the server instead.

## Search and filter components

The theme owns the search box and the filter controls: use Lateen's `data-explorer` for an in-page filter over the
same collection (<https://velella.sh/lateen/components/>), and keep the record links as plain `href`s so the list works
without it.
