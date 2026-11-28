# Design note: the tool island

Epic: tool-island (#1459). Status: accepted.

## Problem

A page can ship one file as a tool (`tool: path`, see [page tools](../page-tools.md)). Nothing says what that file is: the engine copies bytes, the theme guesses. A real tool needs input, data files, package imports, a size limit, and a result a theme can show without knowing the tool. The engine should define that seam and leave the screen to the theme.

## The contract

`src/contracts/tool.ts` holds the types, and `TOOL_CONTRACT_VERSION` (1) lives in `src/contracts/version.ts`, so the contracts entry still loads only the version module. Both come from `@velella/mizzen/contracts`.

A tool module exports `ToolModule` as its default export or as a named export `tool`:

| Field | Why |
| --- | --- |
| `contractVersion` | The module says which contract it was written against. The engine and the theme refuse a newer one instead of guessing. |
| `name` | A short name for diagnostics and the page. |
| `inputs` | A non-empty list of `"file"`, `"paste"`, `"url"`. The theme draws only the widgets the tool accepts. |
| `accept` | Media types and extensions for the file widget. Advice for the picker, not a check. |
| `maxInputBytes` | The largest input the theme should hand over, so a huge file is refused before it is read. |
| `recordsSchema` | The URL of the JSON Schema of one record, so a theme can render a table without knowing the tool, and `mizzen tool check` can validate. |
| `run(input, context)` | The work. It returns a `ToolResult` and never touches the page. |

`ToolInput` is a tagged union. A `file` input carries the name, the media type the browser reported, and the bytes. A `paste` input carries text. A `url` input carries `value`, the text the page read from its address: the query parameter `input`, or the part after `#`. The page shares an input by writing `encodeURIComponent(text)` after `#` (or after `?input=`) and passes `decodeURIComponent` of it to the module. The fragment is never sent to a server, which suits input that should stay on the reader's machine. A fragment that does not decode is an input error the page reports; the module never sees it.

`ToolContext` has an `AbortSignal`, `data(name)` to read a declared data file by its relative name, and `fetch` only when the page declares `network: true`. There is no DOM and no global `document`: a module that needs one is not pure logic, and `mizzen tool check` reports it.

`ToolResult` has a `status` (`ok`, `no-data`, `error`), a one-sentence `message`, `records`, and optionally a `summary` of label and number pairs, `groups` of record indexes, and `downloads` of text or bytes. It is data only. The serialisable part is `schema/tool-result.schema.json`.

## What stays in the theme

Input widgets, drag and drop, progress, the cancel button, how records look, and the download and copy actions. The result carries no HTML, CSS, class name, or rendering hint, and the contract names no theme type. The engine builds and checks the module and hands the theme a URL and the declaration; the theme loads the module with a dynamic `import()` from its own island, so `script-src 'self'` is enough under a strict Content Security Policy.

## Limits of the checks

The purity check is a token scan of the stripped source, not a proof. It misses a global reached through a computed name, a call hidden in a package the scan allows, and code that runs only under a condition the scan cannot see. It exists to catch the common mistake (a tool that draws its own page) early, with the file, line, and column. A package may be listed in `tool.allowImpure` with a reason when the use is not reachable from `run`.

## Compatibility

Adding a field that a module may omit, or a new optional result field, is a minor, additive change and keeps the version. Removing or retyping a field, or requiring a new export, bumps `TOOL_CONTRACT_VERSION`.

## Contract snapshots

`test/fixtures/theme-contract/` holds a SHA-256 of each contract declaration a theme reads (`tool.ts`, `render.ts`). The hash is of the file with LF line endings. A change to the file fails `test/tools/contract.test.ts` until the snapshot is updated in the same commit, so the change shows up in review as an explicit, additive or breaking, edit.
