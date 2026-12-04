# Deterministic build, export, and recovery check for 0.2.9

`test/release-determinism-0.2.9.test.ts` runs the candidate's determinism and recovery checks on one machine with
pinned inputs and no network.

| Check | What it proves | Result |
| --- | --- | --- |
| Repeat build | The same site, theme, and `--as-of` date built twice into two folders hashes every file the same, including HTML, page JSON, Markdown, the source map, search index, and `trust.json`. | pass |
| Repeat export | Two `mizzen export` runs of the same site with the same `--as-of` date produce byte-identical HTML, PDF, local search index, receipts, and candidate digest. | pass |
| Crash recovery | A durable task whose `verify` step fails after `compile` keeps its last healthy checkpoint; a fresh run resumes at `verify`, skips `compile`, never repeats an applied step, and finishes `done`. | pass |
| Terminal replay | Replaying a finished task is refused with `durable.terminal` and applies no step, so the stored receipt is still the recorded one. | pass |
| Rollback | An applied edit transaction rolls back the two files it wrote; a later independent edit to one of them is preserved, and the restored file returns to its pre-transaction bytes. | pass |

Run it alone:

```sh
node --test test/release-determinism-0.2.9.test.ts
```
