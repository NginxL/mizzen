/**
 * `acc-030-capability-descriptor-spec` on the compiled package: `tsc` builds the package into a temporary folder and
 * the case imports `clients/negotiate.js` as a consumer of the artifact does, without the engine or the test sources.
 * It then reads the checked-in descriptor and four hellos, and asserts that two clients with different capabilities
 * get their compatible path, a newer contract is refused before execution, and a missing capability is never a pass.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ClientContractDescriptor, ClientHello, ClientNegotiation } from "../../src/contracts/clients.ts";
import type * as NegotiateModule from "../../src/clients/negotiate.ts";
import type * as VersionModule from "../../src/clients/version.ts";

const PACKAGE = fileURLToPath(new URL("../../", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/capability-descriptor-spec/", import.meta.url));

let compiled: string;
let module: typeof NegotiateModule;
let version: typeof VersionModule;

function json<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as T;
}

/** The compiled preflight result for one hello, checked against the published format version. */
function negotiate(hello: string): ClientNegotiation {
  const result = module.negotiateClient(json<ClientContractDescriptor>("descriptor.json"), json<ClientHello>(hello));
  assert.equal(result.format, version.CLIENT_CONTRACT_VERSION);
  return result;
}

function expected(name: string): ClientNegotiation {
  return json<ClientNegotiation>(name);
}

before(async () => {
  compiled = mkdtempSync(join(tmpdir(), "capability-descriptor-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", compiled],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  module = (await import(pathToFileURL(join(compiled, "clients", "negotiate.js")).href)) as typeof NegotiateModule;
  version = (await import(pathToFileURL(join(compiled, "clients", "version.js")).href)) as typeof VersionModule;
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("the compiled package gives two clients with different capabilities their compatible path", () => {
  assert.equal(version.CLIENT_CONTRACT_VERSION, 1);
  assert.deepEqual(negotiate("full-hello.json"), expected("expected-full.json"));
  assert.deepEqual(negotiate("limited-hello.json"), expected("expected-limited.json"));
  const full = negotiate("full-hello.json");
  const limited = negotiate("limited-hello.json");
  assert.equal(full.status, "ready");
  assert.equal(limited.status, "ready");
  assert.notDeepEqual(full.capabilities, limited.capabilities);
});

test("the compiled package refuses a newer contract before execution", () => {
  assert.deepEqual(negotiate("newer-hello.json"), expected("expected-newer.json"));
  assert.equal(negotiate("newer-hello.json").status, "refused");
});

test("the compiled package never counts a missing capability as a pass", () => {
  assert.deepEqual(negotiate("no-tools-hello.json"), expected("expected-no-tools.json"));
  const limited = negotiate("limited-hello.json");
  for (const fallback of limited.fallbacks) {
    assert.notEqual(
      limited.capabilities.find((entry) => entry.capability === fallback.capability)?.status,
      "available",
      fallback.capability,
    );
  }
  assert.equal(limited.capabilities.find((entry) => entry.capability === "editing")?.status, "unavailable");
  assert.equal(negotiate("no-tools-hello.json").capabilities.find((entry) => entry.capability === "tools")?.status, "unavailable");
});
