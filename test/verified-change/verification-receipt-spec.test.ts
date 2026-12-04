// acc-030-verification-receipt-spec: the compiled package creates the checked-in receipt byte-for-byte, verifies it
// offline against the exact artifacts, and rejects a changed byte, a changed body, and a required check that is
// missing or unrun. The package is compiled into a temporary folder, so this exercises what a consumer installs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as ReceiptModule from "../../src/verification/receipt.ts";
import type { VerificationReceiptInput } from "../../src/contracts/verification.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../fixtures/verified-change/verification-receipt-spec/", import.meta.url));

let compiled: string;
let module: typeof ReceiptModule;

/** Reads one checked-in fixture. */
function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE, name), "utf8")) as T;
}

/** The artifact bytes the fixture's producer writes. */
function artifactsOf(input: VerificationReceiptInput): Map<string, string> {
  return new Map((input.artifacts ?? []).map((artifact) => [artifact.path, artifact.content as string]));
}

/** Problems reduced to what the release gate observes. */
function observed(problems: readonly { path: string; code: string }[]): readonly { path: string; code: string }[] {
  return problems.map(({ path, code }) => ({ path, code }));
}

before(() => {
  compiled = mkdtempSync(join(tmpdir(), "verification-receipt-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", join(compiled, "dist")],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
  symlinkSync(join(PACKAGE, "node_modules"), join(compiled, "node_modules"), "dir");
  symlinkSync(join(PACKAGE, "schema"), join(compiled, "schema"), "dir");
});

after(() => rmSync(compiled, { recursive: true, force: true }));

test("#1607 the installed package creates and verifies the checked-in receipt", async () => {
  module = (await import(pathToFileURL(join(compiled, "dist", "verification", "receipt.js")).href)) as typeof ReceiptModule;
  const input = fixture<VerificationReceiptInput>("input.json");
  const expected = fixture<{
    id: string;
    receipt: string;
    changedArtifact: { artifact: string; problems: readonly { path: string; code: string }[] };
  }>("expected.json");

  const created = module.createVerificationReceipt(input);
  assert.deepEqual(created.problems, []);
  assert.ok(created.receipt !== undefined);
  assert.equal(created.receipt.id, expected.id);
  assert.equal(module.canonicalVerificationReceipt(created.receipt), readFileSync(join(FIXTURE, expected.receipt), "utf8"));
  assert.equal(module.VERIFICATION_RECEIPT_VERSION, 1);

  const shuffled: VerificationReceiptInput = {
    subject: input.subject,
    proofs: [...input.proofs].reverse(),
    checks: [...input.checks].reverse(),
    artifacts: [...(input.artifacts ?? [])].reverse(),
    required: [...input.required].reverse(),
  };
  assert.equal(
    module.canonicalVerificationReceipt(module.createVerificationReceipt(shuffled).receipt!),
    module.canonicalVerificationReceipt(created.receipt),
    "two producers give byte-identical receipts",
  );

  const artifacts = artifactsOf(input);
  const verified = module.verifyVerificationReceipt(created.receipt, artifacts);
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.problems, []);

  const changed = new Map(artifacts);
  const page = changed.get(expected.changedArtifact.artifact)!;
  changed.set(expected.changedArtifact.artifact, "!" + page.slice(1));
  assert.deepEqual(
    observed(module.verifyVerificationReceipt(created.receipt, changed).problems),
    expected.changedArtifact.problems,
    "one changed byte is rejected",
  );

  const tampered = JSON.parse(readFileSync(join(FIXTURE, expected.receipt), "utf8"));
  tampered.subject.id = "build-2026-05-02";
  assert.deepEqual(observed(module.readVerificationReceipt(tampered).problems), [
    { path: "/id", code: "verification-receipt.digest" },
  ], "a changed receipt body is rejected");
});

test("#1607 a missing required check and an unexecuted check fail the gate", async () => {
  if (module === undefined) module = (await import(pathToFileURL(join(compiled, "dist", "verification", "receipt.js")).href)) as typeof ReceiptModule;
  const expected = fixture<{
    missingCheck: { fixture: string; problems: readonly { path: string; code: string }[] };
    modifiedCheck: { fixture: string; problems: readonly { path: string; code: string }[] };
  }>("expected.json");

  for (const entry of [expected.missingCheck, expected.modifiedCheck]) {
    assert.deepEqual(
      observed(module.readVerificationReceipt(fixture(entry.fixture)).problems),
      entry.problems,
      `${entry.fixture} gives its observed diagnostic`,
    );
  }

  const input = fixture<VerificationReceiptInput>("input.json");
  const unrun: VerificationReceiptInput = {
    ...input,
    checks: input.checks.map((check) => check.id === "installed-package" ? { ...check, status: "unrun" } : check),
  };
  const created = module.createVerificationReceipt(unrun);
  assert.ok(created.receipt !== undefined);
  const verified = module.verifyVerificationReceipt(created.receipt, artifactsOf(input));
  assert.equal(verified.ok, false);
  assert.deepEqual(observed(verified.problems), [
    { path: "/checks/1/status", code: "verification-receipt.check-incomplete" },
  ], "an unexecuted required check is never a pass");
});
