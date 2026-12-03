/** The gateway identity boundary: a session opens only with an accepted credential and keeps that actor for its life. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentIdentity } from "../../src/contracts/permissions.ts";
import { copyFixture, harness } from "../mcp-helpers.ts";

const writer: AgentIdentity = { agent: "agent-writer", client: "cli/1.0", credential: "key-writer" };
const reader: AgentIdentity = { agent: "agent-reader", client: "mcp/0.9", credential: "key-reader" };

const verifyCredential = (credential: string): AgentIdentity | undefined => {
  if (credential === "key-writer") return writer;
  if (credential === "key-reader") return reader;
  return undefined;
};

function meta(session: string, credential?: string, extras: Record<string, unknown> = {}): Record<string, unknown> {
  return { session, ...(credential === undefined ? {} : { mizzen: { credential } }), ...extras };
}

test("a session opens only with an accepted credential and cannot change its actor", async () => {
  const h = await harness(copyFixture("docs-site"), { verifyCredential });
  try {
    const missing = (await h.rpc("initialize", { protocolVersion: "2025-06-18", _meta: meta("auth") })) as any;
    assert.equal(missing.error.data.code, "unauthenticated");
    assert.equal(missing.error.data.retryable, false);

    const unknown = (await h.rpc("initialize", { protocolVersion: "2025-06-18", _meta: meta("auth", "key-bogus") })) as any;
    assert.equal(unknown.error.data.code, "unauthenticated");

    const opened = (await h.rpc("initialize", { protocolVersion: "2025-06-18", _meta: meta("auth", "key-writer") })).result;
    assert.deepEqual(opened.capabilities.experimental.mizzen.identity, { agent: "agent-writer", client: "cli/1.0" });

    for (const credential of ["key-reader", "key-bogus"]) {
      const call = (await h.rpc("tools/call", {
        name: "get_page",
        arguments: { page: "/install/" },
        _meta: meta("auth", credential, { agent: "agent-attacker" }),
      })) as any;
      if (credential === "key-reader") {
        assert.equal(call.error.data.code, "identity-mismatch");
        assert.equal(call.error.data.retryable, false);
      } else {
        assert.equal(call.result._meta.actor, "agent-writer");
        assert.equal(call.result._meta.client, "cli/1.0");
      }
    }

    const changed = (await h.rpc("initialize", { protocolVersion: "2025-06-18", _meta: meta("auth", "key-reader") })) as any;
    assert.equal(changed.error.data.code, "identity-mismatch");

    const stranger = (await h.rpc("tools/call", {
      name: "get_page",
      arguments: { page: "/install/" },
      _meta: meta("stranger", "key-bogus"),
    })) as any;
    assert.equal(stranger.error.data.code, "unauthenticated");
  } finally {
    await h.close();
  }
});
