/** Connection bounds: session, in-flight, and queue caps answer overload retryably and keep active state. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "../../src/mcp/server.ts";
import { registryOf } from "../../src/mcp/registry.ts";
import type { Tool } from "../../src/mcp/tool.ts";
import { copyFixture, harness } from "../mcp-helpers.ts";

function tool(name: string, handler: Tool["handler"]): Tool {
  return { name, description: "d", inputSchema: { type: "object", additionalProperties: false }, handler };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

test("a full queue answers overload retryably and admission recovers when it drains", async () => {
  const h = await harness(copyFixture("docs-site"), { limits: { maxInFlight: 1, maxQueue: 1 } });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let running = 0;
  let peak = 0;
  const blocking = tool("blocking", async (_input, ctx) => {
    running += 1;
    peak = Math.max(peak, running);
    await gate;
    running -= 1;
    return { text: "done", data: { snapshot: ctx.session.snapshot } };
  });
  const state = tool("state", async (_input, ctx) => ({ text: "state", data: { snapshot: ctx.session.snapshot } }));
  const server = createServer({
    site: h.site,
    registry: registryOf([blocking, state]),
    info: { name: "t", version: "0" },
    limits: { maxInFlight: 1, maxQueue: 1 },
    log: () => {},
  });
  const call = async (name: string): Promise<any> =>
    ((await server.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } })) as any).result;
  try {
    const first = call("blocking");
    await tick();
    const queued = call("state");
    await tick();
    const overload = await call("state");
    assert.equal(overload.isError, true);
    assert.equal(overload.structuredContent.code, "overload");
    assert.equal(overload.structuredContent.retryable, true);

    release();
    const [finished, admitted] = await Promise.all([first, queued]);
    assert.equal(finished.isError, undefined);
    assert.equal(admitted.structuredContent.snapshot, finished.structuredContent.snapshot);
    assert.equal(peak, 1);

    const recovered = await call("state");
    assert.equal(recovered.isError, undefined);
    assert.equal(recovered.structuredContent.snapshot, finished.structuredContent.snapshot);
  } finally {
    await server.close();
    await h.close();
  }
});

test("the session cap refuses a new session retryably and keeps the open one usable", async () => {
  const h = await harness(copyFixture("docs-site"), { limits: { maxSessions: 1 } });
  try {
    const first = (await h.rpc("initialize", { protocolVersion: "2025-06-18", _meta: { session: "a" } })).result;
    assert.equal(first.capabilities.experimental.mizzen.tasks.sessions, true);

    const second = (await h.rpc("initialize", { protocolVersion: "2025-06-18", _meta: { session: "b" } })) as any;
    assert.equal(second.error.data.code, "overload");
    assert.equal(second.error.data.retryable, true);

    const still = (await h.rpc("tools/call", { name: "get_page", arguments: { page: "/install/" }, _meta: { session: "a" } })).result;
    assert.equal(still.isError, undefined);
    assert.equal(still._meta.snapshot, first.capabilities.experimental.mizzen.snapshot);
  } finally {
    await h.close();
  }
});
