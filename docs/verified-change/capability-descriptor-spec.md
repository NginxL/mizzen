# Portable capability descriptor

Status: implemented for 0.3.0 (`030-capability-descriptor-spec`, #1535, #1590, #1595, #1597). This note fixes the
public contract; the engine is not part of it.

A client and a server agree on what can run from one versioned descriptor and one `initialize` hello. The preflight
either resolves a compatible path, naming every unavailable capability and what happens instead, or refuses with
located problems before any tool runs. A capability the client did not declare is `unavailable`; it is never counted
as a pass, and an absent hello field keeps the conservative default instead of granting a feature.

## Terms

- **Descriptor** is the installed contract a client reads: the contract version, transports, protocol versions, public
  tools with the capabilities they need, answer formats, and one fallback for each capability.
- **Hello** is the client's MCP `initialize` request. This contract reads `protocolVersion`, `clientInfo`, the standard
  `tasks` and `elicitation` declarations, and `capabilities.experimental.mizzen`.
- **Capability** is one independent boolean, in contract order: `tools`, `resources`, `notifications`, `progress`,
  `longRunningTasks`, `approvals`, `editing`, `cursors`, `streaming`, and `crossRepository`.
- **Compatible path** is a `ready` result: every tool the client may call has the capabilities it needs, and every
  tool it may not call is named with its fallback.
- **Refusal** is a `refused` result: no tool may run, and every blocking problem is located at a JSON Pointer.
- **Migration** is a hello with no `contractVersion`. It is read with the version 1 defaults once, reported as
  `migrated`, and never guessed again.

## Version boundary

`CLIENT_CONTRACT_VERSION` is `1`, and every preflight result carries it as `format`. The descriptor carries the same
number as `contractVersion`. Additive capabilities, fields, tools, or fallbacks keep version 1; a change to what a
capability grants, to a refusal code, or to an existing field's meaning bumps it. A hello with a newer or non-integer
version is refused, not coerced.

The contract types live in `src/contracts/clients.ts` and are type-only. The descriptor builder, detection, fallbacks,
and preflight live in `src/clients/` and `src/mcp/`; the package entry stays `version` only.

## Input

```ts
interface ClientContractDescriptor {
  readonly contractVersion: 1;
  readonly transports: readonly ("stdio")[];          // preference order
  readonly protocolVersions: readonly string[];       // newest first
  readonly tools: readonly ClientToolContract[];      // in name order
  readonly receipts: readonly ClientReceiptFormat[];  // in fixed order
  readonly fallbacks: readonly ClientFallbackPath[];  // one per capability, report order
}

interface ClientToolContract {
  readonly name: string;
  readonly requires: readonly (keyof ClientCapabilities)[]; // `tools` is always first
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

interface ClientHello {
  readonly protocolVersion?: string;
  readonly clientInfo?: { readonly name?: string; readonly version?: string };
  readonly capabilities?: {
    readonly tasks?: { readonly requests?: { readonly tools?: { readonly call?: unknown } } };
    readonly elicitation?: unknown;
    readonly experimental?: Readonly<Record<string, unknown>>; // `mizzen`: { contractVersion?, capabilities?, protocolVersions? }
  };
}
```

A hello may name only the capabilities it declares; the rest come from the adapter defaults. The conservative default
is `tools`, `resources`, `notifications`, `editing`, and `cursors` available, and `progress`, `longRunningTasks`,
`approvals`, `streaming`, and `crossRepository` unavailable.

## Output

```ts
interface ClientNegotiation {
  readonly format: 1;
  readonly status: "ready" | "refused";
  readonly client: { readonly id: string; readonly name: string };
  readonly protocolVersion: string;
  readonly capabilities: readonly ClientCapabilityStatus[]; // every capability, contract order
  readonly fallbacks: readonly ClientFallback[];            // unavailable capabilities, report order
  readonly problems: readonly ClientProblem[];              // blocking problems, document order
  readonly migrated: boolean;
}

interface ClientCapabilityStatus {
  readonly capability: keyof ClientCapabilities;
  readonly status: "available" | "unavailable";
  readonly fallback?: string; // what happens instead, when the contract names one
  readonly reason?: string;   // why it is unavailable, when a fallback report names one
}

interface ClientProblem {
  readonly path: string;   // JSON Pointer, such as `/capabilities/tools`; `""` is the document
  readonly code: string;   // stable, never reused for another meaning
  readonly message: string;
}
```

`status` is `ready` exactly when `problems` is empty. A limited client is still `ready` when every missing capability
has a fallback: `apply_edit` without `editing` resolves to `propose_edit`, and a list without `cursors` resolves to
`nextOffset`. `refused` means no call may run, and the caller must not read an empty or partial capability list as
success.

## Refusal codes

| Code | Reported at | When |
|---|---|---|
| `client.version-newer` | `/capabilities/experimental/mizzen/contractVersion` | the hello names a contract version above the installed one |
| `client.version-invalid` | `/capabilities/experimental/mizzen/contractVersion` | the version is not an integer of at least 1 |
| `client.protocol-version-unsupported` | `/capabilities/experimental/mizzen/protocolVersions` | the client and server share no protocol version |
| `client.tools-unavailable` | `/capabilities/tools` | the client declares no tool support, so there is no shared behavior |
| `client.requirement-unavailable` | `/tools/<name>` | a tool needs a capability with no declared fallback |

A protocol version the server does not answer alone is a reported fallback, not a refusal: the server answers with its
newest supported version. An unreadable `experimental.mizzen` block keeps the version 1 defaults and is reported in the
client profile's `problems`; the preflight refuses only the codes above.

## Ordering and determinism

Capabilities are always all ten, in contract order, including the unavailable ones. Fallbacks follow the descriptor's
fixed capability order, not the hello's key order. Problems keep the profile's document order, then the tool order of
the descriptor. Two runs over the same descriptor and hello return the same bytes; no clock, network, or unordered map
is read.

## Fixture and expected results

`test/fixtures/verified-change/capability-descriptor-spec/` holds one descriptor and four hellos with their expected
preflight results:

- `descriptor.json` declares `get_page` (needs `tools`), `apply_edit` (needs `tools` and `editing`), and `list_pages`
  (needs `tools` and `cursors`).
- `full-hello.json` and `expected-full.json`: every capability available, `ready` with no fallbacks or problems.
- `limited-hello.json` and `expected-limited.json`: nine capabilities unavailable with their fallback and reason,
  `ready` because each has a supported path.
- `newer-hello.json` and `expected-newer.json`: contract version 2, `refused` with `client.version-newer` at the
  contract version pointer.
- `no-tools-hello.json` and `expected-no-tools.json`: `tools` false, `refused` with `client.tools-unavailable`; the
  unavailable `tools` status is never a pass.

The source contract is exercised by `test/capability-descriptor-spec.test.ts`. The installed case is
`acc-030-capability-descriptor-spec` in `test/verified-change/capability-descriptor-spec.test.ts`.

## Compiled evidence

`node --test test/verified-change/capability-descriptor-spec.test.ts` compiles the package with
`tsconfig.build.json` into a temporary folder and imports `clients/negotiate.js` from it, as a consumer of the artifact
does, then reads the checked-in descriptor and hellos and reports:

```text
✔ the compiled package gives two clients with different capabilities their compatible path
✔ the compiled package refuses a newer contract before execution
✔ the compiled package never counts a missing capability as a pass
```

The compiled case imports only `clients/negotiate.js` and `clients/version.js`, so it needs no engine state and no
package resolution beyond Node itself. An absent or unexecuted case leaves the release scope entry unproven; this note
is the ledger evidence until the case is registered in `release/scope.json` with the release cut.
