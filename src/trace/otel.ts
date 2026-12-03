/**
 * Opt-in OpenTelemetry export of an audit ledger.
 *
 * Nothing is sent unless the caller both enables export and names an `https:` endpoint. A disabled
 * export, a missing endpoint, an insecure endpoint, or an unavailable collector returns a reason and
 * never throws, so a normal build is identical whatever the collector is doing. The spans are derived
 * from the ledger's hashes, never from prompts, resources, or timestamps read at export time.
 */
import type { AuditDocument, AuditEvent, AuditOtelConfig, AuditOtelResult, AuditOtelSpan } from "../contracts/trace.ts";

/** One HTTP send; injectable so a test never opens a socket. */
export type AuditOtelSender = (
  url: string,
  init: { readonly method: "POST"; readonly headers: Readonly<Record<string, string>>; readonly body: string },
) => Promise<{ readonly ok: boolean }>;

/** The default sender: a POST with JSON, and no retry. */
const fetchSender: AuditOtelSender = async (url, init) =>
  fetch(url, { method: init.method, headers: { ...init.headers }, body: init.body });

/** One span per event: the action, task, identity, and outcome, with ids from the ledger's hashes. */
export function auditSpans(audit: AuditDocument): readonly AuditOtelSpan[] {
  return audit.events.map((event) => spanOf(audit, event));
}

/** One event as a span; a timing field is present only when the event measured it. */
function spanOf(audit: AuditDocument, event: AuditEvent): AuditOtelSpan {
  const start = event.at === undefined ? undefined : String(BigInt(Date.parse(event.at)) * 1_000_000n);
  const duration = event.usage?.durationMs === undefined
    ? undefined
    : String(BigInt(event.usage.durationMs) * 1_000_000n);
  return {
    traceId: audit.id.slice(0, 32),
    spanId: event.hash.slice(0, 16),
    name: `${event.action}:${event.capability}`,
    ...(start === undefined ? {} : { startTimeUnixNano: start }),
    ...(duration === undefined ? {} : { durationNano: duration }),
    attributes: {
      "audit.task": event.task.id,
      "audit.outcome": event.outcome,
      "audit.action": event.action,
      "audit.capability": event.capability,
      ...(event.actor === null ? {} : { "audit.actor": event.actor.agent, "audit.client": event.actor.client }),
      ...(event.delegator === null ? {} : { "audit.delegator": `${event.delegator.kind}/${event.delegator.id}` }),
      ...(event.repository === null ? {} : { "audit.repository": event.repository }),
      ...(event.receipt === null ? {} : { "audit.receipt": event.receipt }),
    },
  };
}

/** Sends the ledger's spans when export is enabled and an `https:` endpoint is configured. */
export async function exportOtel(
  audit: AuditDocument,
  config: AuditOtelConfig,
  send: AuditOtelSender = fetchSender,
): Promise<AuditOtelResult> {
  if (!config.enabled) return { exported: false, reason: "disabled", spans: 0 };
  const endpoint = config.endpoint?.trim() ?? "";
  if (endpoint === "") return { exported: false, reason: "no-endpoint", spans: 0 };
  if (!/^https:\/\//i.test(endpoint)) return { exported: false, reason: "insecure-endpoint", spans: 0 };

  const spans = auditSpans(audit);
  try {
    const response = await send(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(otlpPayload(config.service ?? "mizzen", spans)),
    });
    return response.ok
      ? { exported: true, reason: "exported", spans: spans.length }
      : { exported: false, reason: "unavailable", spans: 0 };
  } catch {
    return { exported: false, reason: "unavailable", spans: 0 };
  }
}

/** A minimal OTLP/HTTP JSON body: one resource, one scope, and the spans. */
function otlpPayload(service: string, spans: readonly AuditOtelSpan[]): unknown {
  return {
    resourceSpans: [{
      resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
      scopeSpans: [{
        scope: { name: "mizzen.audit", version: "1" },
        spans: spans.map((span) => ({
          traceId: span.traceId,
          spanId: span.spanId,
          name: span.name,
          ...(span.startTimeUnixNano === undefined ? {} : { startTimeUnixNano: span.startTimeUnixNano }),
          attributes: Object.entries(span.attributes).map(([key, value]) => ({ key, value: { stringValue: value } })),
        })),
      }],
    }],
  };
}
