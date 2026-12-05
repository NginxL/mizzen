# AsyncAPI reference

Commit a pinned AsyncAPI document alongside the site and opt in to the reader:

```yaml
apiReference:
  format: asyncapi
  source: api/orders.yaml
  path: /reference/ # optional: this is the default
```

Mizzen reads **AsyncAPI 3.0.x** and **AsyncAPI 2.x** (`2.0.0`–`2.6.x`) in YAML or JSON from a file inside the site. Builds and previews never fetch remote specifications or external `$ref` targets. Every `$ref` must be a local JSON pointer (`#/...`) into the same document.

## Output and stable URLs

The reader extracts:

- **Servers**: server name, resolved URL (`host` + `pathname` in 3.0, `url` in 2.x), `protocol`, `protocolVersion`, `description`, and sorted `variables`.
- **Channels**: channel id, `address`, `title`, `summary`, `description`, linked servers, and channel messages.
- **Operations**: operation id, `action` (`send` or `receive`), target channel, `title`, `summary`, `description`, sorted `tags`, `deprecated`, and resolved messages.
- **Messages and payload schemas**: `name`, `title`, `summary`, `description`, `contentType`, and normalized JSON Schema `payload` and `headers` (with local `$ref`s expanded).

Each operation produces one doc page at `<base><path><operationId>/` sorted by URL, plus an index page at `<base><path>` listing servers, channels, and operations in deterministic code-point order. Page front matter carries the aligned JSON model under `apiReference`, and Mizzen writes the corresponding page JSON and searchable HTML/Markdown twins.

## Diagnostics and unsupported content

Errors fail the import atomically without writing partial reference pages:

- `asyncapi.input`: missing, unreadable, outside-site, or syntactically invalid YAML/JSON input.
- `asyncapi.unsupported-version`: missing or unsupported `asyncapi` version (only `3.0.x` and `2.0.0`–`2.6.x` are supported).
- `asyncapi.reference-missing`: unresolved local `$ref`, positioned at the `$ref` value (one-based line and column).
- `asyncapi.reference-external`: non-local `$ref`, positioned at the `$ref` value.
- `asyncapi.reference-cycle`: cyclic `$ref` chain, positioned at the `$ref` value.
- `asyncapi.duplicate-id`: two operation ids that collide after case folding.
- `asyncapi.unsupported`: warning for unsupported constructs such as non-JSON-Schema multi-format `schemaFormat` payloads.

## Preview and surface coverage

`mizzen surface <site> --json` is a read-only preview. It records `{ title, version, asyncapi }` in `report.source.asyncapi` and inventories operations (`operation:<id>`), channels (`symbol:asyncapi:channel:<id>`), messages (`symbol:asyncapi:message:<id>`), and servers (`symbol:asyncapi:server:<name>`) in the `api` area.

## Release evidence

`release/scope.json` requires `acc-030-asyncapi-reference` through the compiled package CLI. The fixtures in `test/fixtures/verified-change/asyncapi-reference/` verify deterministic surface preview, aligned JSON/HTML build output for `orders.yaml`, and positioned `asyncapi.reference-missing` at `unresolved.yaml:10:15`.
