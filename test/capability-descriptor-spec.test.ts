/**
 * The capability descriptor contract in the source tree: one descriptor, two clients with different
 * capabilities, and a version boundary. A limited client gets a compatible path with every missing
 * capability named; an unreadable version or no tools at all is refused before execution. A missing
 * capability is never reported as available.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ClientContractDescriptor, ClientHello, ClientNegotiation } from "../src/contracts/clients.ts";
import { negotiateClient } from "../src/clients/negotiate.ts";
import { CAPABILITY_KEYS } from "../src/clients/registry.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/verified-change/capability-descriptor-spec/", import.meta.url));

function json<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as T;
}

const descriptor = json<ClientContractDescriptor>("descriptor.json");

function negotiate(hello: string): ClientNegotiation {
  return negotiateClient(descriptor, json<ClientHello>(hello));
}

test("a full client is ready with every capability available", () => {
  const result = negotiate("full-hello.json");
  assert.equal(result.format, 1);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.fallbacks, []);
  assert.deepEqual(result.capabilities, CAPABILITY_KEYS.map((capability) => ({ capability, status: "available" })));
  assert.equal(result.client.id, "claude-code");
  assert.equal(result.protocolVersion, "2025-06-18");
});

test("a limited client gets a compatible path and no missing capability counts as a pass", () => {
  const result = negotiate("limited-hello.json");
  assert.equal(result.status, "ready");
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.capabilities.map((entry) => entry.capability), CAPABILITY_KEYS);
  const editing = result.capabilities.find((entry) => entry.capability === "editing");
  assert.equal(editing?.status, "unavailable");
  assert.match(editing?.fallback ?? "", /propose_edit/);
  assert.deepEqual(
    result.fallbacks.map((fallback) => fallback.capability),
    ["resources", "notifications", "progress", "long-running-tasks", "approvals", "editing", "cursors", "streaming", "cross-repository"],
  );

  // Every fallback names an explicitly unavailable capability; none of them is a pass.
  for (const fallback of result.fallbacks) {
    const status = result.capabilities.find((entry) => entry.status === "unavailable" && entry.fallback === fallback.fallback);
    assert.ok(status, fallback.capability);
  }
  assert.equal(result.capabilities.filter((entry) => entry.status === "available").length, 1);
});

test("two clients with different capabilities get different but compatible paths", () => {
  const full = negotiate("full-hello.json");
  const limited = negotiate("limited-hello.json");
  assert.notDeepEqual(full.capabilities, limited.capabilities);
  assert.equal(full.status, "ready");
  assert.equal(limited.status, "ready");
  assert.deepEqual(full, negotiateClient(descriptor, json<ClientHello>("full-hello.json")), "the same input gives the same result");
  assert.deepEqual(limited, negotiateClient(descriptor, json<ClientHello>("limited-hello.json")));
});

test("a newer contract is refused at its pointer before execution", () => {
  const result = negotiate("newer-hello.json");
  assert.equal(result.status, "refused");
  assert.deepEqual(result.problems.map((problem) => [problem.code, problem.path]), [
    ["client.version-newer", "/capabilities/experimental/mizzen/contractVersion"],
  ]);
  assert.match(result.problems[0]!.message, /newer than the supported version 1/);
});

test("a client without tools is refused and the missing capability stays unavailable", () => {
  const result = negotiate("no-tools-hello.json");
  assert.equal(result.status, "refused");
  assert.deepEqual(result.problems.map((problem) => [problem.code, problem.path]), [
    ["client.tools-unavailable", "/capabilities/tools"],
  ]);
  assert.equal(result.capabilities.find((entry) => entry.capability === "tools")?.status, "unavailable");
});

test("an unsupported protocol and a requirement with no fallback are refused deterministically", () => {
  const unsupported = negotiateClient(descriptor, {
    capabilities: { experimental: { mizzen: { contractVersion: 1, protocolVersions: ["1999-01-01"] } } },
  });
  assert.equal(unsupported.status, "refused");
  assert.equal(unsupported.problems[0]?.code, "client.protocol-version-unsupported");

  const noFallback: ClientContractDescriptor = {
    ...descriptor,
    fallbacks: descriptor.fallbacks.filter((path) => path.capability !== "editing"),
  };
  const result = negotiateClient(noFallback, {
    capabilities: {
      experimental: { mizzen: { contractVersion: 1, capabilities: { tools: true, editing: false } } },
    },
  });
  assert.equal(result.status, "refused");
  assert.deepEqual(result.problems.map((problem) => [problem.code, problem.path]), [
    ["client.requirement-unavailable", "/tools/apply_edit"],
  ]);
});
