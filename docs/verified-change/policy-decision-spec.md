# Portable Policy Decisions

Status: version 1, specified for 0.3.0 (`030-policy-decision-spec`, #1536, #1598, #1601, #1606). This note fixes the
public contract; the replay compiles into the package as `dist/permissions/decision.js`.

A policy decision says whether one request is allowed, who asked, which resource an allowed request acted on, the
policy fingerprint, the snapshot, the approval reference, and the rule that decided it. Replaying one fixed policy
and snapshot gives the same decision and the same canonical bytes every time.

Authentication belongs to the host. A replay reads the already-verified actor and never authenticates, fetches a
credential, consults a session, or reaches the network.

## Terms

- **Policy** is the version-1 access policy in `schema/access-policy.schema.json`, parsed by `parseAccessPolicy`.
- **Snapshot** is the one input snapshot every request in a replay is decided against.
- **Actor** is the verified `AgentIdentity` (`agent`, `client`, `credential` reference); it is `null` for an
  unattributed build. The credential field is a key id, never a secret.
- **Policy fingerprint** is the SHA-256 of the normalized policy; it never names a file or a host.
- **Resource** is the thing an allowed decision acted on: a read target, a write path, a runner, or a network
  destination. A denial carries no resource.
- **Approval reference** is the id of the approval that covered an allowed request, or `null`.

## Version boundary

`POLICY_DECISION_VERSION` is `1`, exported from `@velella/mizzen/contracts` and written as `version` on every
decision and report. Additive fields keep version 1; a change to what a field means, to the denial rule, or to the
replay order bumps it.

The contract types live in `src/contracts/permissions.ts` and are type-only. The replay lives in
`src/permissions/decision.ts`, so the package entry stays `version` only and no engine module becomes public by landing
beside it.

## Input

```ts
interface PolicyDecisionInput {
  readonly policy: unknown;                       // a version-1 access policy document
  readonly snapshot: string;                      // non-empty; every request is decided against it
  readonly requests: readonly PolicyDecisionRequest[];
}

interface PolicyDecisionRequest extends Omit<AccessRequest, "task" | "snapshot"> {
  // capability, actor, delegator, operation, resource, path, scope, runner, inputs, resources,
  // arguments, destination, stage, approvals
}
```

`task` and `snapshot` come from the fixed policy and the replay input, so every request shares them. A request that
names another task or snapshot is not part of this replay; the caller builds one replay per snapshot.

## Output

The replay returns exactly one of:

- a `PolicyDecisionReport` with a `PortablePolicyDecision` per request, sorted by actor id, capability, rule, and
  canonical text;
- the parser's `{ path, code, message }` problems and no report. A replay is refused whole, so a partial decision list
  is never read.

```ts
interface PolicyDecisionReport {
  readonly version: 1;
  readonly task: string;      // the task named by the fixed policy
  readonly snapshot: string;
  readonly policy: string;    // SHA-256 of the normalized policy
  readonly decisions: readonly PortablePolicyDecision[];
}

interface PortablePolicyDecision {
  readonly version: 1;
  readonly decision: "allow" | "deny";
  readonly capability: AccessCapability;
  readonly operation?: AccessOperation;
  readonly actor: AgentIdentity | null;
  readonly delegator?: AgentDelegation;
  readonly resource?: PolicyDecisionResource; // only when decision is "allow"
  readonly policy: string;
  readonly snapshot: string;
  readonly approval: string | null;
  readonly rule: string;
  readonly reason: string;
  readonly denial?: AccessDenial;             // only when decision is "deny"
}
```

`PolicyDecisionResource.kind` is a read kind (`page`, `block`, `collection`, `record`, `field`, `audience`, `other`) or
`path`, `runner`, or `destination`. `AccessDenial` carries the stable code, the fingerprint, the capability scope, and
a safe next action.

## Denial safety

A denied decision never copies the refused value. It omits `resource`, so no page id, source path, destination,
runner name, audience, classification, or field value appears. `reason` is the engine's fixed sentence for the rule,
and `denial.action` is derived from the rule alone.

The existing audit line is not reused here: an audit line may name a resource for a denial, which is appropriate for a
private ledger but not for a decision handed to the requesting audience.

## Canonical replay

`canonicalPolicyDecisionReport(report)` is the text a producer writes and a consumer compares:

- object keys sorted by code point at every level;
- decisions sorted by actor id (unattributed first), capability, rule, then canonical text;
- no insignificant whitespace, no trailing spaces, exactly one trailing LF;
- no timestamps, host names, or paths outside the report.

The same input in any array order therefore gives byte-identical text. The policy fingerprint is deterministic for the
same policy document, and a changed rule or grant changes it.

## Diagnostics

Every refusal is a JSON Pointer and a stable code. The policy parser's existing `access-policy.*` codes are returned
unchanged; the replay adds:

| Code | Reported at | When |
|---|---|---|
| `policy-decision.invalid-replay` | `/snapshot` | the snapshot is empty |
| `access-policy.*` | the policy JSON Pointer | the fixed policy is invalid, unscoped, duplicated, or has a field allowlist outside its collections |

A refusal returns no report and no decisions.

## Fixtures

`test/fixtures/verified-change/policy-decision-spec/` holds the representative cases:

| Fixture | Expected |
|---|---|
| `input.json` and `expected.json` | Nine requests against one policy and snapshot: an allowed read, an allowed execute, an approval-covered write, and six denials covering classification, audience, write path, runner, network destination, and capability. The allowed write names `approval-write-1`; every denial has no `resource`. |
| `invalid-policy.json` and `expected-invalid.json` | A granted write with no path or scope is refused at `/capabilities/write` with `access-policy.write-unscoped`; no report. |

The contract is exercised by `test/policy-decision-spec.test.ts` from the source tree, and by
`test/verified-change/policy-decision-spec.test.ts` from the compiled package artifact. The installed case id is
`acc-030-policy-decision-spec`.

## Conformance

A producer conforms when an independent implementation maps the same policy and snapshot to the same decisions and
canonical bytes. A consumer conforms when it replays the fixed fixture, gets the expected allow/deny per request, and
finds no refused source, path, destination, audience, or value in a denial. Conformance is claimed only for the fields
the fixtures exercise.

## Compiled evidence

`node --test test/verified-change/policy-decision-spec.test.ts` compiles the package with `tsconfig.build.json` into a
temporary folder and imports `permissions/decision.js` from it, as a consumer of the artifact does, then reports:

```text
✔ the installed package replays the fixed policy and snapshot to the expected decisions
✔ the installed package keeps a denial free of the refused source and value
✔ the installed package refuses an invalid policy with its positioned diagnostic
```

An absent or unexecuted case leaves the release scope entry unproven; this note is the ledger evidence until the case
is registered in `release/scope.json` with the release cut.
