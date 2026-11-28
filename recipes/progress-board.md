# A progress board from one state file

One state file holds several tables. Each table is its own collection, the pages group and count them, and the day
counts move with the as-of date. The fixture is `fixtures/org-pages/`; every snippet is copied from it, and
`test/org-pages/recipes.test.ts` fails when a snippet drifts from the fixture.

## Data layout

`_data/state.json` is one object whose keys are the tables:

```json file=_data/state.json
  "owners": [
    {
      "id": "platform",
      "name": "Platform team",
      "lead": "Dana Rivers"
    },
```

A table that is an object of objects gives one record per key, and the key is the `id`:

```json file=_data/state.json
  "summary": {
    "active": {
      "count": 4,
      "label": "Active repositories"
    },
```

## Config

Name the same file in three collections and pick a table with `records`:

```yaml file=mizzen.yml
  repositories:
    source: _data/state.json
    records: repositories
    template: _templates/repository.md
    permalink: /repositories/{id}/
    dates: [updated]
    derived:
      idle: { field: updated, kind: days-since }
  owners:
    source: _data/state.json
    records: owners
  summary:
    source: _data/state.json
    records: summary
```

`days-since` counts whole days from the field to the as-of day, so `mizzen build --as-of 2027-01-01` gives a later
count without touching the data.

## Page source

The board shows each table with `::data-table`, and the list page groups the repositories by owner:

```md file=board.md
::data-table{from=summary columns=id,count,label}

::data-table{from=owners columns=id,name,lead}
```

```md file=repositories.md
list:
  collection: repositories
  group: { field: owner, order: key }
  sort: [id]
  fields: [id, owner, status, updated]
```

The record page prints the day count:

```md file=_templates/repository.md
Owner: :field[owner]. Last update: :field[updated]. Idle days: :field[idle].
```

## Charts, filters, and badges

Use Lateen's `bar-chart` for counts per owner and `badge` for a status (<https://velella.sh/lateen/components/>). They
read the same collections, and the tables above are the fallback when a component is not present.

## Limits

- `::data-table` shows a collection's stored fields, not derived values such as `idle`; derived values show on the
  record page.
- A redirect page cannot carry a query string without a script; see the lookup recipe.
