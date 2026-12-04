# Security and privacy check for 0.2.9

`test/release-security-0.2.9.test.ts` runs the release candidate's defensive checks on the checkout. Each check prints
one result line, so a release run records a result per requirement rather than one aggregate pass.

| Check | What it proves | Result |
| --- | --- | --- |
| Private page and record | A page with `visibility: [staff]` and a collection with `visibility: private` are absent from a public build, and their canary text appears in no output file, including HTML, page JSON, Markdown twins, `llms.txt`, `llms-full.txt`, source map, sitemap, feeds, search index, and the access manifest. | pass |
| Private block | A `:::private` block in a public page is absent from that page's rendered HTML in a public build. | pass |
| Remote bind | `mizzen mcp --bind 0.0.0.0` without `--credentials` exits 2 with `Refusing to bind`, so an unauthenticated remote gateway never listens. | pass |
| Credential in a receipt | A search sync against a fake host returns a verified receipt whose JSON contains the digest and counts but not the synthetic write credential. | pass |
| Untrusted provider output | A provider answer with no valid citation is refused as `unsupported-answer`/`unknown`, so its text never becomes a published claim. | pass |

The checks use synthetic values (`PRIVATE-CANARY-1945`, `BLOCK-CANARY-1945`, `synthetic-write-key-1945`) that exist
nowhere in the repository, so a hit is a leak and not a fixture match. Authorization through the gateway, sandbox
containment, cross-project isolation, and audit redaction are exercised by the shipped acceptance tests recorded in
`docs/acceptance-ledger-0.2.9.md`; this check is the release-level gate over the same public entry points.

Run it alone:

```sh
node --test test/release-security-0.2.9.test.ts
```
