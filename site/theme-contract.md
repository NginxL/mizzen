---
title: Theme contract versions
description: What THEME_CONTRACT_MAJOR and THEME_CONTRACT_MINOR mean, which Mizzen release implements which contract version, how a theme declares the range it needs, and how the other versioned contracts differ.
layout: doc
permalink: /theme-contract/
---

A theme never imports the engine. It reads frozen types from `@velella/mizzen/contracts` and gets props from the build. The theme contract is the set of those types a theme depends on, and it has a version so a theme author can tell which engine a theme was written for.

## What the numbers mean

`@velella/mizzen/contracts` exports two integers:

- `THEME_CONTRACT_MAJOR` changes when a type a theme reads changes in a way that breaks an existing theme: a field removed or renamed, a type narrowed, a required field added.
- `THEME_CONTRACT_MINOR` changes when a type gains something a theme may use but does not have to: an optional field, a new export. A theme written for an earlier minor of the same major keeps working.

The numbers are plain integers. Read them as numbers; do not build them from, or compare them with, a version string.

| Contract version | Mizzen release | What it adds |
| --- | --- | --- |
| 1.0 | 0.2.7 | The first numbered theme surface. |
| 1.1 | 0.2.8 | The tool island description for layouts, the page table-of-contents range, and the social image template. All additive. |
| 1.2 | 0.2.9 | Page visibility and the site access state. All additive. |
| 1.6 | 0.2.9 | The interactive example payload on a page, after the deploy and playground additions. Additive. |
| 1.7 | 0.2.9 | The editorial state on a page, the editorial queue entry, and the withheld page on the site. Additive. |
| 1.8 | 0.2.9 | The offline export document, PDF, and receipt records. Additive. |
| 1.9 | 0.3.0 | Optional source hash and translation review metadata on pages. Additive. |

## The deprecation rule

An additive change raises the minor in the release that adds it. A breaking change raises the major, and only after a release that announced the deprecation: the old shape keeps working for one release, with a changelog entry that names it, before the major changes. A theme that targets the earlier major can then be moved in a release of its own.

`test/theme-contract.test.ts` holds the guard. Each contract file a theme imports has its own recorded hash of its declaration, so a change to the theme-facing types fails the test until the hash, a changelog fragment, and the version number change together.

## Declare the range a theme needs

A theme says which contract it was written for in the manifest it exports from `src/index.ts`:

```ts
export const theme = {
  name: "my-theme",
  folders: ["layouts", "chrome", "components"],
  contract: { major: 1, minMinor: 1 },
};
```

`major` is the contract major the theme targets. `minMinor` is the lowest minor it needs, and may be left out. When the theme loads, Mizzen compares the range with its own numbers:

- A theme with a different `major` is `theme.contract-unsupported`.
- A theme whose `minMinor` is higher than the engine's minor is `theme.contract-unsupported`.
- A `contract` written with strings or other non-integers is `registry.invalid-manifest`. Mizzen does not parse version strings and does not guess a compatible version.
- A theme that declares nothing is not checked.

The message names both versions and tells you to upgrade Mizzen (or, for an older major, the theme).

## Other versioned contracts

The theme contract is not the only versioned surface. Each of these has its own number, owner, and schedule, and none of them moves the theme numbers.

| Contract | Constant | Owner | Read by |
| --- | --- | --- | --- |
| Tool module (`ToolModule`, `ToolInput`, `ToolContext`, `ToolResult`) | `TOOL_CONTRACT_VERSION` in `@velella/mizzen/contracts` | The tool island | A tool module's author, through `contractVersion` |
| Client adapter | `CLIENT_CONTRACT_VERSION` | The agent clients | An agent client; a theme never consumes it |
