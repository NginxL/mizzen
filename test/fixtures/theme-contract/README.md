# Theme contract snapshots

One file per contract file a theme imports: `<file>.sha256` holds the SHA-256 of that file's declaration (`.d.ts`).

## Two checks, two hash schemes

- `test/theme-contract.test.ts` builds the declarations the way `npm pack` does (`tsc` with `tsconfig.build.json`),
  removes comments, collapses whitespace, and hashes each file. It covers `config.ts`, `content.ts`, `data.ts`,
  `nav.ts`, and `output.ts`. A doc comment or a reformat does not change a hash; an added field, type, or export does.
- `render.ts.sha256`, `tool.ts.sha256`, and `theme.ts.sha256` are the SHA-256 of the source file with LF line endings,
  checked by `test/tools/contract.test.ts`. They belong to the tool-island and social-image epics and are not rewritten
  here.

The MCP, eval, and trace contracts are not hashed: themes do not import them.

## When a hash fails

The failure names the file. The change is a change to the theme-facing contract, so:

1. Run `THEME_CONTRACT_UPDATE=1 node --test test/theme-contract.test.ts` to rewrite the hash files.
2. Add a changelog fragment under `changelog.d/`.
3. Raise `THEME_CONTRACT_MINOR` in `src/contracts/version.ts` for an additive change, or `THEME_CONTRACT_MAJOR` for a
   breaking one, which needs one release of deprecation notice first.

## A new contract file

A contract file that a theme starts importing gets its own `<file>.sha256` and an entry in the list at the top of
`test/theme-contract.test.ts`. Each epic adds its own hash file, so two epics never edit the same fixture.
