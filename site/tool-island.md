---
title: Tool island
description: Give a page its own tool module that Mizzen compiles for the browser, checks for purity and size, and runs in Node with mizzen tool check.
layout: doc
permalink: /tool-island/
---

A tool island is a small program that lives on one page: a word counter, a converter, a validator. The page owns the module, Mizzen compiles it for the browser, and the theme draws the inputs and shows the result. The engine never draws the tool; it builds the module, checks it, and hands the theme a description of it.

## Declare a tool module

Name the module in the page's front matter:

```yaml
tool:
  module: tool/word-stats.ts
  data:
    - tool/stop-words.json
  maxBytes: 262144
```

The module is a `.ts` or `.js` file inside the site source. `tool: some/file.js` as a plain string keeps the older meaning: that one file is copied under the same path and nothing is compiled. The object form accepts these keys:

| Key | What it does |
| --- | --- |
| `module` | The tool module to compile. Required. |
| `data` | Data files the module reads with `context.data(name)`. They are copied byte for byte. |
| `network` | `true` lets the module call `fetch`. Default `false`. |
| `maxBytes` | The byte budget of the minified module graph. Default 262144 (256 KB). |
| `allowImpure` | Packages the purity check skips, each with the reason their DOM or `fetch` use cannot be reached from `run`. |

## What a module exports

A module's default export is an object with a contract version, a name, the input kinds it accepts, and a `run` function:

```ts
export default {
  contractVersion: 1,
  name: "word-stats",
  inputs: ["paste", "file", "url"],
  recordsSchema: "word-stats.schema.json",
  async run(input, context) {
    // ...
    return { status: "ok", message: "Counted 12 words.", records: [], downloads: [] };
  },
};
```

The contract version is 1. A module that declares a newer version than the engine knows is refused.

## Three input kinds

- `paste` carries `text`, typed or pasted by the reader.
- `file` carries the file's `name`, `type`, and `bytes`. The file never leaves the browser.
- `url` carries `value`, the text the page read from its own address, either `?input=` or the part after `#`. A fragment is never sent to a server, so it suits input that should stay on the reader's machine.

## The result

`run` returns an object that matches `schema/tool-result.schema.json`: a `status` (`ok`, `no-data` for valid input that held nothing to report, or `error` with the reason in `message`), a `message`, `records`, and optional `downloads`, each with a `name`, a `mediaType`, and `bytes`. When the module names a `recordsSchema`, every record must match it.

## Data files

List a data file under `data` and read it inside `run`:

```ts
const bytes = await context.data("tool/stop-words.json");
```

The build copies each file to `assets/tools/<name>/data/` without changing it. Data files have their own budget of 10 MB and do not count against `maxBytes`.

## Imports and the byte budget

Each file in the module graph becomes its own browser module, written to `assets/tools/<folder>/` with a content hash in its name. Relative imports and bare imports both work. A bare import resolves from the nearest `node_modules` through the package's `exports` map, using the `import`, `browser`, and `default` conditions.

The build refuses, with a diagnostic at the import:

- a CommonJS package (`tool.import-commonjs`);
- a `node:` import (`tool.import-node`);
- JSON imported without an import attribute (`tool.import-json`);
- an import cycle (`tool.import-cycle`);
- a path that leaves the site source (`tool.import-escape`).

If the minified graph is larger than `maxBytes` the build reports `tool.over-budget`. Every tool also gets a `tool.size` info line with its size, so growth is visible before it hits the limit.

## Purity

A module must be pure: `run` turns an input into a result and touches nothing else. The build scans the module and every package it imports, skipping comments, strings, and regular expressions, and reports `tool.not-pure` for:

- the DOM globals such as `document`, `window`, and `localStorage`;
- `innerHTML` and `insertAdjacentHTML`;
- imports of `.css`, `.html`, or `.svg` files;
- `fetch`, including `globalThis.fetch`, unless the page sets `network: true`. The `fetch` on the `context` object is always allowed.

When a package uses the DOM in code `run` can never reach, list it under `allowImpure` with the reason. The build then reports `tool.impure-allowed` as information instead of an error.

## Check a tool in Node

```sh
mizzen tool check tool/word-stats.ts --root . --data . --input paste=notes.txt --input file=notes.txt
```

The command builds the module into a temporary folder, imports it in Node, and runs it once per `--input kind=path`. It then checks that:

- the exports have the contract shape and a version the engine knows;
- each result matches the result schema and the module's `recordsSchema`;
- each run finishes within `--timeout` milliseconds (`--network` lets a module that declares network use call `fetch`);
- the module is pure and inside its budget.

With no `--input`, the module runs once with an empty input of its first declared kind. `--format json` prints the report as JSON. The exit code is 0 when every check passes, 1 when one fails, and 2 for a bad command line. See the [command reference](/cli/) for every flag.

## What the theme receives

A layout gets a `tool` prop on a page that declares a tool module, and none on any other page:

| Field | Meaning |
| --- | --- |
| `src` | The URL of the compiled entry module under the site's base path, with a content hash in its name. |
| `data` | Each declared data file's name and its URL under the base path. |
| `network` | `true` when the page lets the module use `fetch`. |
| `contractVersion` | The tool contract version the build was made for. |

The theme loads `src` with a dynamic `import()` from its own island and gives the module a context whose `data(name)` fetches the URL in `data`. The engine writes the module files and data files only for a tool that built without an error; a tool with an error gives its page no `tool` prop. A module that several pages declare is built once and shared. The hash in each file name changes when any byte of the module or its data changes, and the page's rendered HTML changes with it.
