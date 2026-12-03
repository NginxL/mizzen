// acc-029-scale-reliability-4: CPU, memory, storage, and request quotas are charged per identity and project, and a breach is confined to that scope.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createQuotaLedger, type QuotaLimits } from "../../src/runtime/quota.ts";

const limits = (extra: Partial<QuotaLimits> = {}): QuotaLimits => ({
  cpuMs: 1_000,
  memoryMb: 100,
  storageMb: 1_000,
  requests: 2,
  ...extra,
});

test("a scope may spend up to its limit and the request after it is refused", () => {
  const ledger = createQuotaLedger({ policies: [{ identity: "agent-a", project: "docs", limits: limits() }] });
  const scope = { identity: "agent-a", project: "docs" };
  assert.equal(ledger.charge(scope, { requests: 1 }).allowed, true);
  assert.equal(ledger.charge(scope, { requests: 1 }).allowed, true);

  const refused = ledger.charge(scope, { requests: 1 });
  assert.equal(refused.allowed, false);
  assert.deepEqual(refused.problems.map((problem) => [problem.path, problem.code]), [["/requests", "quota.exceeded"]]);
  assert.match(refused.problems[0]!.message, /agent-a in docs would spend 3 requests/);
  assert.deepEqual(refused.usage, { cpuMs: 0, memoryMb: 0, storageMb: 0, requests: 2 }, "a refusal spends nothing");
});

test("a breach in one scope never blocks another identity or project", () => {
  const ledger = createQuotaLedger({
    policies: [
      { identity: "agent-a", project: "docs", limits: limits({ requests: 1 }) },
      { identity: "agent-a", project: "product", limits: limits({ requests: 5 }) },
      { identity: "agent-b", limits: limits({ requests: 5 }) },
    ],
  });
  const docs = { identity: "agent-a", project: "docs" };
  assert.equal(ledger.charge(docs, { requests: 1 }).allowed, true);
  assert.equal(ledger.charge(docs, { requests: 1 }).allowed, false);

  assert.equal(ledger.charge({ identity: "agent-a", project: "product" }, { requests: 4 }).allowed, true);
  assert.equal(ledger.charge({ identity: "agent-b", project: "docs" }, { requests: 4 }).allowed, true);
  assert.deepEqual(ledger.usageOf({ identity: "agent-a", project: "docs" }), {
    cpuMs: 0,
    memoryMb: 0,
    storageMb: 0,
    requests: 1,
  });
  assert.equal(ledger.usageOf({ identity: "agent-b", project: "docs" }).requests, 4);
});

test("CPU, memory, and storage are independent limits", () => {
  const ledger = createQuotaLedger({ policies: [{ identity: "agent-a", project: "docs", limits: limits() }] });
  const scope = { identity: "agent-a", project: "docs" };
  const over = ledger.charge(scope, { cpuMs: 900, memoryMb: 101, storageMb: 2_000 });
  assert.equal(over.allowed, false);
  assert.deepEqual(over.problems.map((problem) => problem.path), ["/memoryMb", "/storageMb"]);
  assert.equal(ledger.usageOf(scope).cpuMs, 0, "a refused charge records no partial usage");

  assert.equal(ledger.charge(scope, { cpuMs: 900, memoryMb: 100, storageMb: 1_000 }).allowed, true);
  assert.equal(ledger.charge(scope, { cpuMs: 101 }).allowed, false);
});

test("the identity policy applies to every project when none names one", () => {
  const ledger = createQuotaLedger({ policies: [{ identity: "agent-a", limits: limits({ requests: 1 }) }] });
  assert.equal(ledger.charge({ identity: "agent-a", project: "one" }, { requests: 1 }).allowed, true);
  assert.equal(ledger.charge({ identity: "agent-a", project: "two" }, { requests: 1 }).allowed, true);
});

test("an invalid limit or charge is refused instead of guessed", () => {
  assert.throws(() => createQuotaLedger({ policies: [{ identity: "a", limits: limits({ memoryMb: -1 }) }] }), RangeError);
  assert.throws(() => createQuotaLedger({ policies: [], defaults: limits({ cpuMs: Number.NaN }) }), RangeError);

  const ledger = createQuotaLedger({ policies: [] });
  const refused = ledger.charge({ identity: "a", project: "p" }, { requests: -1 });
  assert.equal(refused.allowed, false);
  assert.equal(refused.problems[0]?.code, "quota.invalid");
  assert.equal(ledger.charge({ identity: " ", project: "p" }, {}).problems[0]?.code, "quota.scope");
});
