# TypeDoc reference fixture

Self-contained local fixture for `acc-030-typedoc-reference`, modeled after the [TypeDoc JSON schema](https://typedoc.org/).

- `before.json` exports module `codec`, interface `Codec`, class `JsonCodec` (implementing `Codec` with a resolved `Codec` link and an unresolved `MissingHelper` link), function `encode(input: string): string` at `src/codec.ts:12:2`, and an unsupported `Reference` reflection (`AliasRef`, kind `4194304`).
- `after.json` updates `encode` to `encode(input: string, encoding: string): string` at `src/codec.ts:12:2`, so `symbol:typedoc:function:codec.encode(string)` is removed and `symbol:typedoc:function:codec.encode(string,string)` is added.
- `invalid.json` uses unsupported `schemaVersion: "1.0"` at `invalid.json:4:5`.
