/**
 * #1796: the child receives only the profile's environment names, and credential files never reach the workspace.
 *
 * A canary host variable is dropped unless the profile names it. A credential file in the source is skipped instead of
 * copied, so the overlay, the child, and the output cannot show it.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isSandboxCredentialPath, runSandbox } from "../../src/runtime/sandbox.ts";

const limits = { cpuMs: 5_000, memoryMb: 256, diskMb: 16, processes: 16, deadlineMs: 5_000, outputBytes: 8_192 };

const profile = {
  version: 1,
  filesystem: { read: ["**"], write: ["**"] },
  network: { allow: [] },
  env: ["MIZZEN_SAFE"],
  limits,
} as const;

test("#1796 a host variable outside the allowlist and a credential file do not reach the run", async () => {
  const source = mkdtempSync(join(tmpdir(), "mizzen-1796-"));
  const previous = process.env.MIZZEN_CANARY;
  process.env.MIZZEN_CANARY = "canary-secret";
  try {
    mkdirSync(join(source, ".ssh"));
    writeFileSync(join(source, ".ssh", "id_rsa"), "private-key\n");
    writeFileSync(join(source, ".env"), "TOKEN=secret\n");
    writeFileSync(join(source, "note.md"), "public\n");
    const result = await runSandbox({
      profile,
      source,
      env: { MIZZEN_SAFE: "yes", MIZZEN_CANARY: "should-not-pass" },
      command: "/bin/sh",
      args: ["-c", 'printf "%s|" "${MIZZEN_CANARY-unset}"; printf "%s|" "${MIZZEN_SAFE-unset}"; cat .env 2>/dev/null || printf "no-env|"; cat .ssh/id_rsa 2>/dev/null || printf "no-key|"; cat note.md'],
    });
    assert.equal(result.status, "ok", result.stderr);
    assert.equal(result.stdout, "unset|yes|no-env|no-key|public\n");
    assert.equal(result.stdout.includes("canary-secret"), false);
    assert.equal(result.stdout.includes("secret"), false, "neither credential value appears in output");
  } finally {
    if (previous === undefined) delete process.env.MIZZEN_CANARY;
    else process.env.MIZZEN_CANARY = previous;
    rmSync(source, { recursive: true, force: true });
  }
});

test("#1796 credential paths are recognized by name and by folder", () => {
  for (const path of [".env", ".ssh/id_ed25519", ".aws/credentials", "certs/server.pem", "keys/deploy.key", ".npmrc"]) {
    assert.equal(isSandboxCredentialPath(path), true, path);
  }
  for (const path of ["docs/guide.md", "notes/env.example", "src/keyboard.ts"]) {
    assert.equal(isSandboxCredentialPath(path), false, path);
  }
});
