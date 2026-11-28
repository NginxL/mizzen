# Tool island sample

A small site with one tool page (`tool/`) and one page without a tool (`index.md`). The tool module `tool/word-stats.ts`
counts words. It takes all three input kinds, imports an ESM package (`packages/word-split`), reads a data file with
`context.data`, and returns a CSV download. Every value is invented.

Install the package, then check the module in Node:

```sh
(cd examples/tool-island && npm install)
node bin/mizzen.ts tool check examples/tool-island/tool/word-stats.ts --root examples/tool-island --data examples/tool-island --input paste=examples/tool-island/index.md
```

`test/tools/acceptance.test.ts` runs this check from a temporary copy.
