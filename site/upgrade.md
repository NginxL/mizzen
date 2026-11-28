---
title: Upgrade to 0.2.8
description: Upgrade a 0.2.7 site without changing its Markdown, config, URLs, or output, and adopt the tool island, table of contents control, theme social templates, theme contract versions, and the data-site gaps when you need them.
layout: doc
permalink: /upgrade/
---

# Upgrade to 0.2.8

An existing `0.2.7` docs or data site needs no content migration. Every new key, contract, and command is opt-in:
keeping your Markdown, `mizzen.yml`, navigation, and theme as they are builds the same pages at the same URLs. The one
output that differs is the redirect page, which now forwards the old address's query string and fragment. A build still
opens no network connection unless you configure one.

If you are coming from `0.2.6` or earlier, read the [0.2.7 upgrade notes](https://github.com/velella-sh/mizzen/blob/v0.2.7/site/upgrade.md) first.

## Update and check

After `0.2.8` is published, update the engine in the site's project:

```sh
npm install --save-dev @velella/mizzen@0.2.8
npx mizzen check .
npx mizzen build . --out dist
npx mizzen verify dist
```

Commit `package.json` and `package-lock.json`. Keep your existing theme. Lateen `0.2.3` is the published theme the
release workflow compares with; Lateen `0.2.5` is the current published theme, so read [Lateen 0.2.5](/theme/) before
you bump it. Node 24 or later is still required.

## What is new

| Change | What you do | Read |
| --- | --- | --- |
| The object form of `tool:` and `mizzen tool check` | Replace `tool: file.js` with `tool: { module: ... }` to compile a module for the browser. The string form is unchanged. | [Tool island](/tool-island/) |
| Table of contents control | Add `{.no-toc}` to a heading, or `toc` to a page or `mizzen.yml`. | [Table of contents control](/toc/) |
| Social image templates and tokens from a theme | Nothing, unless your theme ships them; a site template of the same name still wins. | [Social images from a theme](/social-images/) |
| Theme contract version numbers | Import `THEME_CONTRACT_MAJOR` and `THEME_CONTRACT_MINOR` from `@velella/mizzen/contracts`; a theme can declare the range it needs. | [Theme contract versions](/theme-contract/) |
| `records` on local and `npm:` sources, and a list `source` | Set them on a collection to read a nested path or several files as one collection. | [Collections](/data/collections/) |
| Redirect forwarding | Nothing. A redirect page appends the old query string and fragment to the target. | [Outputs](/outputs/) |

The [0.2.8 contract and upgrade guide](https://github.com/velella-sh/mizzen/blob/main/docs/upgrade-0.2.8.md) gives each
change with its schema, export, command, or output, and an example.

## What stays the same

- Existing CLI commands and flags keep their meaning and exit codes. `tool check` is the one new command.
- Markdown pages, front matter, navigation, and their URLs keep working.
- A page that sets none of the new keys writes the same HTML, JSON, and Markdown as before.
- Report formats keep their `version`: a consumer reads the engine revision from `version` in `@velella/mizzen`.

## Compatibility evidence

The published baseline is `@velella/mizzen@0.2.7`. `scripts/release-compat.ts` builds the committed compatibility site
with that package and with the candidate tarball and reports URL, effective-configuration, CLI, contract-surface, and
public-output differences in one review report. The committed `fixtures/compat-0.2.7/` records the baseline, the one
intended output difference with its reason, and every added command, schema, and type; a second fixture holds a site
that uses the string form of `tool:` and a site template for social images, and it matches `0.2.7` byte for byte. The
release workflow reruns the comparison on the exact candidate tarball and uploads the report.

`release/scope.json` records, for each feature of this release, the public acceptance case or test that proves it. The
release workflow runs those cases from the installed tarball and again from the exact npm version.
