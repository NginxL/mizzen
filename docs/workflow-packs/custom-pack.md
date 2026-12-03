# Workflow packs: build your own

A workflow pack is a versioned JSON manifest. It names the work: the parameters a run supplies, the
checkpointed steps in order, the outputs, the evidence each output needs, and the checks that prove
it. Mizzen supplies the runner, the checkpoint, the receipt, and the acceptance gate; you supply the
tool that performs one step. Nothing in a pack contains code, a model, or a network address.

This page documents the contract implemented in `src/contracts/task.ts` and `src/packs/workflow.ts`,
`src/packs/workflow-lock.ts`, `src/packs/workflow-params.ts`, and `src/packs/workflow-run.ts`, the
schema in `schema/workflow-pack.schema.json`, and the original example under
`test/fixtures/workflow-packs/custom/`, which `test/agent-ops/workflow-packs-10.test.ts` runs end to
end.

```console
$ mizzen workflow verify <manifest.json> [--lock <lock.json>]
$ mizzen workflow list [--dir <path>] [--json]
```

`<manifest.json>` is a local file; verification never contacts a registry. `--lock` also checks the
reviewed lock. A consumer pack needs no change to Mizzen itself: keep the manifest and its lock in
your repository, pass them to your runner, and let the installed `mizzen` validate them.

## The manifest

The contract version is **1**. The JSON Schema is `schema/workflow-pack.schema.json` (draft
2020-12, closed with `additionalProperties: false`). The parser validates against it first and then
applies the cross-field rules. Every key is required unless the table says otherwise:

| Key | Meaning |
| --- | --- |
| `version` | Contract version; only `1` is accepted. |
| `id` | Pack identity, such as `api-change` or `acme/onboarding`. A namespace keeps your pack from colliding with a shipped one. |
| `title` | One line, shown by discovery. |
| `packVersion` | Your pack's version, such as `0.1.0`. A manifest change needs a new version and a reviewed lock. |
| `description` | Optional sentence-length detail. |
| `inputs` | The parameters a run may supply. A step can only name a declared input. |
| `capabilities` | The capabilities a run needs, such as `read:content`. |
| `policy.approval` | `none`, or `human` to require an approved review before a `publish.` step runs. |
| `steps` | The ordered work, each with its tool, inputs, outputs, budget, and `checkpoint: true`. |
| `outputs` | Each output with the evidence kinds it needs and the checks that prove it. |
| `acceptance` | Each criterion names one of those checks, or sets `review: true` for human review. |
| `sources` | Optional pinned origins: `{ "ref": "...", "digest": "<sha256>" }`. |

An input has `name`, `type` (`string`, `number`, `boolean`, `string[]`, or `path`), and optionally
`description`, `required`, `default`, `enum`, and `secret`. A secret value is kept out of prompts,
reports, and diagnostics: the runner hands the executor both the real value and a copy where it is
`[redacted]`.

A step's `outputs` names declared output ids it produces. Every declared output must be produced by
a step. An output's `evidence` lists evidence kinds; the runner accepts an evidence reference of the
form `<kind>:<detail>`, such as `signature-diff:renderWidget`, and fails an output whose required
kind never appears.

## A two-step pack

`test/fixtures/workflow-packs/custom/manifest.json` is an original, runnable example:

```json
{
  "version": 1,
  "id": "acme/onboarding",
  "title": "Draft an onboarding page",
  "packVersion": "0.1.0",
  "inputs": [
    { "name": "topic", "type": "string", "required": true },
    { "name": "outline", "type": "path", "required": true }
  ],
  "capabilities": ["read:content", "write:proposal"],
  "policy": { "approval": "none" },
  "steps": [
    {
      "id": "outline",
      "uses": "acme.outline",
      "inputs": ["outline"],
      "outputs": ["topic-outline"],
      "budget": { "contextTokens": 1000, "toolCalls": 2, "timeMs": 60000 },
      "checkpoint": true
    },
    {
      "id": "draft",
      "uses": "acme.draft",
      "inputs": ["topic"],
      "outputs": ["draft-proposal"],
      "budget": { "contextTokens": 2000, "toolCalls": 3, "timeMs": 60000 },
      "checkpoint": true
    }
  ],
  "outputs": [
    { "id": "topic-outline", "evidence": ["source-span"], "checks": ["outline"] },
    { "id": "draft-proposal", "evidence": ["source-span", "diff"], "checks": ["docs-check"] }
  ],
  "acceptance": [
    { "id": "outline", "statement": "The outline covers the topic.", "check": "outline" },
    { "id": "docs", "statement": "The draft passes the docs check.", "check": "docs-check" }
  ],
  "sources": [
    { "ref": "docs/onboarding.md", "digest": "d5b0ba31aa8a29335e73ddce0dd8f4b37bb4e01babffe7ddea37106ecb8eaddc" }
  ]
}
```

Run it with parameters `{ "topic": "first-deploy", "outline": "docs/onboarding.md" }`. The executor
returns one result per step: one reference per declared output and the evidence it produced. With
both printed checks passed, the documented result is `test/fixtures/workflow-packs/custom/expected.json`:

```json
{
  "success": true,
  "outputs": [
    { "id": "topic-outline", "refs": ["outline:onboarding"], "evidence": ["source-span:docs/onboarding.md:1-12"] },
    {
      "id": "draft-proposal",
      "refs": ["draft:onboarding"],
      "evidence": ["source-span:docs/onboarding.md:1-12", "diff:onboarding"]
    }
  ]
}
```

The runner refuses a success if either check is not `passed`, if an output's evidence kind is
missing, or if the `human` policy has no approval. A completed checkpoint without proof is never a
finished workflow.

## The lock

`mizzen workflow verify manifest.json --lock manifest.lock.json` compares the manifest with the
reviewed lock. The lock pins the pack id, its version, the manifest digest, and every source digest:

```json
{
  "version": 1,
  "pack": { "id": "acme/onboarding", "version": "0.1.0", "digest": "<manifest sha256>" },
  "origins": [{ "ref": "docs/onboarding.md", "digest": "<source sha256>" }]
}
```

Change a parameter, step, output, or source and verification fails at the exact field, such as
`/pack/digest` or `/origins/0/digest`, until you review the change and rebuild the lock. This is what
keeps an installed pack byte-for-byte the one you approved.

## An invalid field

`test/fixtures/workflow-packs/custom/invalid.json` adds one field a step does not accept: `"retry":
2`. Because the schema is closed, the diagnostic names the exact location:

```console
$ mizzen workflow verify test/fixtures/workflow-packs/custom/invalid.json
/steps/1/retry: The workflow pack at `/steps/1/retry` must NOT have additional properties. (workflow.schema)
```

The same pointer is reported by `parseWorkflowPackManifest`, so a test or an editor can highlight the
field without guessing. A misspelled input, an undeclared step output, an unproduced output, or a
criterion that names no declared check is refused the same way, with `/inputs/0/name`,
`/steps/0/outputs`, `/outputs/2`, or `/acceptance/0/check`.
