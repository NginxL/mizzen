# Contract changes and upgrade steps for 0.2.9

`0.2.9` adds trusted agent operations — a gateway session, identity and policy, sandboxed execution, durable tasks,
multi-repository change sets, workflow packs, audit — and closes documentation gaps with ask-docs, the API playground,
search providers, interactive examples, authoring studio, editorial workflow, private documentation, deploy previews,
external importers, and offline export. An existing `0.2.8` site needs no content migration: every new config key,
front-matter key, command, and contract is opt-in, and a site that sets none of them writes the same 197 public files,
33 canonical links, two redirect rules, and 31 sitemap URLs as before. That result is recorded in
`fixtures/compat-0.2.8/README.md` and checked by `test/compat-0.2.8.test.ts`.

The package export map is unchanged (`@velella/mizzen`, `./contracts`, `./reports`, `./package.json`), the theme contract
stays major `1` and only gains minor keys (now `8`), and the gateway, sandbox, playground, evidence, and workflow-pack
contract versions start at `1`. Each change below names the public entry point that proves it and a migration example
that `test/upgrade-guide-0.2.9.test.ts` runs.

## Update and check

```sh
npm install --save-dev @velella/mizzen@0.2.9
npx mizzen check .
npx mizzen build . --out dist
npx mizzen verify dist
```

Keep the theme you have. Lateen `0.2.8` is the published theme the release compares with, and the theme contract minor
only adds fields a `0.2.8` theme may ignore. Node 24 or later is still required.

## Gateway sessions over MCP (`gateway-session`)

- **Public entry:** `mizzen mcp <dir>` is the gateway. `initialize` reports `sessionVersion` and
  `sessionContractVersion` (`GATEWAY_SESSION_VERSION = 1`); a client that asks for another version is refused with a
  `protocol`-stage error that names the supported version. The four existing operations and the tool list keep their
  names, and a client descriptor declares the fallback for a capability it does not have.
- **Migration:** none. A client that does not send a session version is treated as version `1`. The MCP client
  configuration is byte-identical to `0.2.8`:
- **Example:**

```sh
npx mizzen mcp . --print-config claude-code
```

## Identity, policy, and sandbox (`agent-policy`)

- **Public entry:** `AgentIdentity`, `AgentDelegation`, `AccessPolicy`, `SandboxProfile`, and `SandboxReceipt` in
  `@velella/mizzen/contracts`; `schema/access-policy.schema.json`. Two optional keys were added: `classifications`
  limits the data classes a task may read, and a runner's `arguments` allowlist limits the arguments a command receives.
- **Migration:** a policy without either key keeps its `0.2.8` meaning — public reads only, and no command arguments.
- **Example:**

```json
{
  "version": 1,
  "classifications": ["public", "internal"],
  "runners": [{ "tool": "lint", "arguments": ["--check"] }]
}
```

The sandbox runs a step in a temporary workspace with a read-only snapshot, a writable overlay, a closed network, and an
environment allowlist. A run that is denied, over budget, or cancelled writes a receipt and leaves the source alone.

## Durable task state (`durable-task`)

- **Public entry:** `schema/durable-task-state.schema.json` (version `1`) and the unchanged `mizzen agent task`
  commands. State and checkpoints live under `.mizzen/agent/durable/`; a state without a valid checksum, version, or
  snapshot is not resumed, and the last healthy checkpoint is offered instead.
- **Migration:** none. Tasks registered with `0.2.8` have no durable state and run exactly as before; the first
  checkpoint is written by the next run.
- **Example:** register the task you already use, then read its state through the same status command:

```sh
npx mizzen agent task status <task-id> .
```

A crash after a step resumes from that checkpoint and does not repeat a successful step. `cancel` keeps the last
recoverable state, and replay with the same input and lock gives the same receipt.

## Workflow packs (`workflow-packs`)

- **Public entry:** `mizzen workflow list|verify|run` and `schema/workflow-pack.schema.json` (version `1`). A pack names
  parameters, ordered steps, outputs, evidence, and checks; its lock pins the reviewed manifest, and verification never
  contacts a registry. Four packs ship: api-change, docs-migration, incident, and release.
- **Migration:** none. A project that ran no pack is untouched; a consumer pack is a local manifest plus a lock.
- **Example:**

```sh
npx mizzen workflow verify ./pack/manifest.json --lock ./pack/manifest.lock.json
```

## External providers: ask-docs, search, and the playground (`providers`)

- **Public entry:** the ask provider contract, `searchIndex` with `schema`-described documents, and the playground
  manifest and renderer data. A build keeps working offline: it writes the static Pagefind index and the neutral search
  index, and never calls a model, search provider, or API. A sync, a question, or a request is an explicit operation
  with credentials from the operation's environment and a receipt.
- **Migration:** none. `search`, `api`, and the existing Pagefind output keep their meaning; a site that configures no
  provider builds the same bytes. A provider that returns html is sanitized before it reaches the renderer, and a
  response without a valid citation is refused.
- **Example:** a normal build still writes the local index and no provider call:

```sh
npx mizzen build . --out dist
```

## Editorial workflow (`editorial-workflow`)

- **Public entry:** `editorial.lock.json` (version `1`) at the site root and `editorial-queue.json` (plus the optional
  queue page) in the output. States are `draft`, `in-review`, `changes-requested`, `approved`, and `scheduled`; a page
  publishes only when its approvals meet the policy and, for `scheduled`, the build's as-of date reached its date.
- **Migration:** none. A site without `editorial.lock.json` publishes every page as before; only a page named in the
  lock is withheld, and a withheld page keeps its URL in `urls.lock.json` for a later redirect.
- **Example:**

```json
{ "version": 1, "pages": [{ "page": "guide/draft.md", "state": "draft" }] }
```

```sh
npx mizzen build . --out dist --as-of 2026-12-01
```

## Visibility and private documentation (`visibility`)

- **Public entry:** `visibility` in `mizzen.yml`, a page's front matter, and a collection, in
  `schema/config.schema.json` and `schema/front-matter.schema.json`; `mizzen build --audience <name>`; and the access
  manifest, `llms.txt`, page JSON, source map, feeds, API, sitemap, and search index that a public variant leaves the
  private page out of. `private` means nobody in a public build; a list means every named audience must be held.
- **Migration:** none. An absent value is `public`, and `visibility: public` writes the same pages, JSON, and Markdown
  as no key at all (the access manifest and cache headers record the explicit value).
- **Example:**

```yaml
visibility: [staff]
```

```sh
npx mizzen build . --out dist --audience staff
```

## Offline export (`offline-export`)

- **Public entry:** `mizzen export [dir] --format html|pdf|both --out <dir> --audience <name> --locale <tag> --as-of
  <date>`. The bundle carries `print.html`, the per-page HTML, a local search index and fallback list, an offline
  stylesheet, the PDF, `offline-export.json`, and `offline-export-receipt.json`. The renderer, page selection, and
  audience are recorded with hashes; the same input produces the same bytes on a second run.
- **Migration:** none. Export is a new explicit command and does not change `build` or `verify`.
- **Example:**

```sh
npx mizzen export . --out _export --format both --as-of 2026-12-01
```

A PDF or bundle whose links, metadata, or source page cannot be produced fails the command; an incomplete artifact is
never reported as a successful export.

## Check the upgrade

```sh
npm install --save-dev @velella/mizzen@0.2.9
npx mizzen check .
npx mizzen verify dist
```
