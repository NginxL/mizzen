/** Issue #1857: OpenTelemetry export happens only with explicit enablement and an https endpoint. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AuditOtelSender } from "../../src/trace/otel.ts";
import { auditSpans, exportOtel } from "../../src/trace/otel.ts";
import { AUDIT_SECRET, auditFixture } from "../audit-fixture.ts";

/** A sender that remembers every call and succeeds. */
function recorder(): { readonly send: AuditOtelSender; readonly calls: { readonly url: string; readonly body: string }[] } {
  const calls: { readonly url: string; readonly body: string }[] = [];
  return {
    calls,
    send: async (url, init) => {
      calls.push({ url, body: init.body });
      return { ok: true };
    },
  };
}

test("export is inert when disabled, unconfigured, or insecure", async () => {
  const audit = auditFixture();
  const before = JSON.stringify(audit);
  const disabled = recorder();
  assert.deepEqual(await exportOtel(audit, { enabled: false, endpoint: "https://collector.example" }, disabled.send), {
    exported: false,
    reason: "disabled",
    spans: 0,
  });
  const unconfigured = recorder();
  assert.deepEqual(await exportOtel(audit, { enabled: true }, unconfigured.send), {
    exported: false,
    reason: "no-endpoint",
    spans: 0,
  });
  const insecure = recorder();
  assert.deepEqual(await exportOtel(audit, { enabled: true, endpoint: "http://collector.example" }, insecure.send), {
    exported: false,
    reason: "insecure-endpoint",
    spans: 0,
  });
  assert.deepEqual(disabled.calls, []);
  assert.deepEqual(unconfigured.calls, []);
  assert.deepEqual(insecure.calls, []);
  assert.equal(JSON.stringify(audit), before);
});

test("an unavailable collector is a reason, never a failed build", async () => {
  const audit = auditFixture();
  const sender: AuditOtelSender = async () => {
    throw new Error("connection refused");
  };
  assert.deepEqual(await exportOtel(audit, { enabled: true, endpoint: "https://collector.example" }, sender), {
    exported: false,
    reason: "unavailable",
    spans: 0,
  });
  const failed: AuditOtelSender = async () => ({ ok: false });
  assert.equal(
    (await exportOtel(audit, { enabled: true, endpoint: "https://collector.example" }, failed)).reason,
    "unavailable",
  );
});

test("an enabled export sends spans derived from the ledger hashes, with no secret", async () => {
  const audit = auditFixture();
  const { send, calls } = recorder();
  assert.deepEqual(await exportOtel(audit, { enabled: true, endpoint: "https://collector.example" }, send), {
    exported: true,
    reason: "exported",
    spans: 4,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://collector.example");
  const body = calls[0]!.body;
  assert.equal(body.includes(AUDIT_SECRET), false);
  assert.equal(body.includes(audit.id.slice(0, 32)), true);
  assert.equal(body.includes(audit.events[0]!.hash.slice(0, 16)), true);
  assert.equal(body.includes("agent-writer"), true);

  const spans = auditSpans(audit);
  assert.deepEqual(spans.map((span) => span.name), [
    "read:read",
    "propose-edit:write",
    "execute:execute",
    "propose-publish:publish",
  ]);
  assert.match(spans[0]!.traceId, /^[0-9a-f]{32}$/);
  assert.match(spans[0]!.spanId, /^[0-9a-f]{16}$/);
  assert.deepEqual(auditSpans(audit), spans);
});
