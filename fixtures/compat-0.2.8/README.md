# 0.2.8 compatibility baseline

`baseline.json` records the output of the published `@velella/mizzen@0.2.8` for the compatibility site in
`../compat-0.2.4/site`, built with the fixed test theme in `../compat-0.2/theme`: every public file's SHA-256, each HTML
page's canonical link, the `_redirects` file, and the sitemap URLs.

```sh
node scripts/release-compat.ts --baseline @velella/mizzen@0.2.8 \
  --write-baseline fixtures/compat-0.2.8/baseline.json
```

`test/compat-0.2.8.test.ts` builds the site from this checkout and compares every byte. The release workflow installs
the published `0.2.8` package beside the candidate tarball and compares them live, including the URL surface, the
effective configuration, the CLI inventory and probes (among them the MCP client configuration), the shipped schemas,
and the exported contract names. Do not regenerate a baseline to make a test pass: a reviewed difference gets a reason
here and an entry in `intended.json` first.

## Intended differences in public output

None. The candidate writes the same 197 files, 33 canonical links, two redirect rules, and 31 sitemap URLs as
`0.2.8`, and its effective configuration is identical. A file that changes without an entry in `intended.json` fails
the release comparison.

## Intended differences the report lists

The report also lists additions a site does not use unless it opts in. Every one is additive; nothing was removed or
changed in a way an existing `0.2.8` site can observe.

| Section | Difference | Reason and upgrade path |
| --- | --- | --- |
| CLI commands | Added: `examples embeds lock`, `examples embeds run`, `export`, `trace audit`, `workflow`. | Interactive examples, offline export, audit observability, and workflow packs. No existing command or exit code changed; a site that ignores them behaves as before. |
| CLI options | Added: `--audience`, `--bind`, `--credentials`, `--locale`, `--max-asset-bytes`, `--max-pages`. | Private docs, the MCP HTTP bind, offline export locale, and export limits. Each belongs to its new command; existing options keep their meaning. |
| CLI `--help` probe | The help text changed. | It lists the five new commands. The inventory adds them and removes none. |
| MCP `--print-config` probe | Same output as `0.2.8`. | The MCP client configuration is unchanged. |
| Schemas | Added: `audit.schema.json`, `change-envelope.schema.json`, `durable-task-state.schema.json`, `workflow-pack.schema.json`. Changed: `access-policy.schema.json` (classification and command-argument allowlists), `config.schema.json` (site, page, and collection `visibility`), `front-matter.schema.json` (page `visibility`). | Every new schema describes a new artifact; every new key is optional and defaults to the `0.2.8` behavior (public, public-only reads, no runners). None removed. |
| Contract types | Added 297 types for agent sessions, policy, sandbox, durable tasks, change sets, client compatibility, workflow packs, audit, ask docs, playground, search, examples, authoring, editorial, visibility, deploy, importers, and export. None removed. | New public contracts behind opt-in commands and config. The export map keys did not change. |

The candidate's `package.json` export map is byte-identical to `0.2.8`, so `@velella/mizzen`, `@velella/mizzen/contracts`,
`@velella/mizzen/reports`, and `@velella/mizzen/package.json` resolve as before.
