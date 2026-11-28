# A dashboard from one data file

One `_data` object with nested arrays becomes a page of tables, and a run's age becomes a band that a page can print.
The fixture is `fixtures/org-pages/` (the `generate.ts` script writes it); every snippet below is copied from it, and
`test/org-pages/recipes.test.ts` fails when a snippet drifts from the fixture.

## Data layout

`_data/dashboard.json` holds the sections, each an array of objects with an `id`, and a list of runs. A number that was
never measured is `null`, or is left out:

```json file=_data/dashboard.json
      {
        "id": "windows",
        "seconds": null,
        "warnings": null
      }
```

## Config

The runs are also a collection, so a derived value can use each run's date. `bands` compare the days left to the date,
so a date in the past is negative: `below: -45` means "more than 45 days ago". `referenceDate` names the day the
bands count from, and `mizzen build --as-of <date>` moves it.

```yaml file=mizzen.yml
  runs:
    source: _data/dashboard.json
    records: runs
    template: _templates/run.md
    permalink: /runs/{id}/
    dates: [ran]
    referenceDate: dashboard.runDate
    derived:
      stale:
        field: ran
        bands:
          - { below: -45, value: stale }
          - { below: -14, value: aging }
          - { value: fresh }
```

## Page source

`::data-table` reads an array of the data tree with `from=` (the nested path is dotted) or a collection by name, and
shows the `columns` you list. A value that was never measured leaves an empty cell and keeps its row:

```md file=dashboard.md
## Build

::data-table{from=dashboard.sections.build columns=id,seconds,warnings}

## Lint

::data-table{from=dashboard.sections.lint columns=id,errors,files}

## Runs

::data-table{from=runs columns=id,ran,passed,coverage sort=ran}
```

The run page prints the band with `:field[stale]`:

```md file=_templates/run.md
Band: :field[stale].
```

## Charts, filters, and badges

Mizzen writes the data; the theme draws it. Lateen's `bar-chart`, `data-explorer`, and `badge` components read the same
collections and tables, and the pages above stay readable without them. Use the component names and the Lateen
documentation (<https://velella.sh/lateen/components/>); do not depend on the markup a component happens to emit.

## Limits

- `::data-table` does not show derived values (such as `stale`) and has no placeholder for a missing value; derived
  values show on the record page, as above.
- Nothing in the build reads the clock: the same files and the same `--as-of` day give the same bytes.
