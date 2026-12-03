// acc-029-deploy-previews-9: rollback and delete require an approval bound to this preview and build hash, and the
// guard refuses production or a different snapshot before the host is called.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeployHostAdapter, DeployOperation, DeployReceipt } from "../../src/contracts/output.ts";
import { createDeployManifest } from "../../src/outputs/deploy-manifest.ts";
import { deployApprovalOf, deployPreview } from "../../src/outputs/deploy-host.ts";
import { clean, deployFixture, evidenceOf } from "../deploy-previews-fixture.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function host(): { adapter: DeployHostAdapter; calls: DeployOperation[] } {
  const calls: DeployOperation[] = [];
  return {
    calls,
    adapter: {
      name: "fake",
      version: 1,
      credentialEnv: "FAKE_TOKEN",
      operations: ["create", "update", "verify", "rollback", "delete"],
      plan: (manifest) => ({
        host: "fake",
        basePath: manifest.basePath,
        files: manifest.files.map((file) => ({
          path: file.path,
          publicPath: `${manifest.basePath}/${file.path}`,
          sha256: file.sha256,
        })),
        redirects: manifest.redirects,
        headers: manifest.headers,
        settings: {},
      }),
      create: async () => {
        calls.push("create");
        return { ok: true, id: "preview-1", url: "https://preview.example/1/" };
      },
      update: async () => {
        calls.push("update");
        return { ok: true, id: "preview-1", url: "https://preview.example/1/" };
      },
      verify: async () => {
        calls.push("verify");
        return { ok: true };
      },
      rollback: async () => {
        calls.push("rollback");
        return { ok: true, id: "preview-1", url: "https://preview.example/1/" };
      },
      delete: async () => {
        calls.push("delete");
        return { ok: true, id: "preview-1" };
      },
    },
  };
}

test("#1942 rollback and delete run only with a matching approval and last known snapshot", async () => {
  const live = await deployFixture();
  const older = await deployFixture({ pages: { "index.md": "---\ntitle: Home\nlayout: doc\n---\n\nOlder.\n" } });
  try {
    const { adapter, calls } = host();
    const liveManifest = createDeployManifest({
      basePath: live.basePath,
      evidence: evidenceOf(live),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const olderManifest = createDeployManifest({
      basePath: older.basePath,
      evidence: evidenceOf(older),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const created = await deployPreview(
      adapter,
      { operation: "create", manifest: liveManifest, task: "docs-preview", commit: COMMIT, evidence: evidenceOf(live) },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.ok(created.preview !== undefined);
    const preview: DeployReceipt = created.receipt;

    const approval = deployApprovalOf("maintainer", "rollback", created.preview, liveManifest.buildHash);
    const rolledBack = await deployPreview(
      adapter,
      {
        operation: "rollback",
        manifest: olderManifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(older),
        previous: created.preview,
        expectedBuildHash: liveManifest.buildHash,
        approval,
      },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.equal(rolledBack.receipt.status, "rolled-back");
    assert.equal(rolledBack.receipt.previousBuildHash, liveManifest.buildHash);
    assert.equal(rolledBack.receipt.buildHash, olderManifest.buildHash);
    assert.deepEqual(calls, ["create", "rollback"]);

    const deleted = await deployPreview(
      adapter,
      {
        operation: "delete",
        manifest: liveManifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(live),
        previous: created.preview,
        expectedBuildHash: liveManifest.buildHash,
        approval: deployApprovalOf("maintainer", "delete", created.preview, liveManifest.buildHash),
      },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.equal(deleted.receipt.status, "deleted");
    assert.equal(deleted.receipt.url, null);
    assert.deepEqual(calls, ["create", "rollback", "delete"]);
    assert.equal(preview.status, "created");
  } finally {
    clean(live);
    clean(older);
  }
});

test("#1942 production, another snapshot, or a missing approval is refused before the host call", async () => {
  const live = await deployFixture();
  try {
    const { adapter, calls } = host();
    const manifest = createDeployManifest({
      basePath: live.basePath,
      evidence: evidenceOf(live),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const created = await deployPreview(
      adapter,
      { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence: evidenceOf(live) },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.ok(created.preview !== undefined);
    calls.length = 0;

    const production = createDeployManifest({
      basePath: live.basePath,
      evidence: evidenceOf(live),
      environment: "production",
      visibility: "public",
      commit: COMMIT,
    });
    const deniedProduction = await deployPreview(
      adapter,
      {
        operation: "delete",
        manifest: production,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(live),
        previous: created.preview,
        expectedBuildHash: manifest.buildHash,
        approval: deployApprovalOf("maintainer", "delete", created.preview, manifest.buildHash),
      },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.equal(deniedProduction.receipt.status, "failed");
    assert.ok(deniedProduction.receipt.problems.some((problem) => problem.code === "deploy.environment"));

    const otherSnapshot = await deployPreview(
      adapter,
      {
        operation: "delete",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(live),
        previous: created.preview,
        expectedBuildHash: "f".repeat(64),
        approval: deployApprovalOf("maintainer", "delete", created.preview, "f".repeat(64)),
      },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.equal(otherSnapshot.receipt.status, "failed");
    assert.ok(otherSnapshot.receipt.problems.some((problem) => problem.code === "deploy.build-hash"));

    const wrongApproval = await deployPreview(
      adapter,
      {
        operation: "delete",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(live),
        previous: created.preview,
        expectedBuildHash: manifest.buildHash,
        approval: { approvedBy: "maintainer", operation: "delete", preview: "another-preview", buildHash: manifest.buildHash },
      },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.equal(wrongApproval.receipt.status, "failed");
    assert.ok(wrongApproval.receipt.problems.some((problem) => problem.code === "deploy.approval"));

    const missingApproval = await deployPreview(
      adapter,
      {
        operation: "rollback",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(live),
        previous: created.preview,
        expectedBuildHash: manifest.buildHash,
      },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.equal(missingApproval.receipt.status, "failed");
    assert.ok(missingApproval.receipt.problems.some((problem) => problem.code === "deploy.approval"));

    assert.deepEqual(calls, [], "no refused operation reaches the host");
  } finally {
    clean(live);
  }
});

test("#1942 rolling back to the preview's current build is refused", async () => {
  const fixture = await deployFixture();
  try {
    const { adapter, calls } = host();
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const created = await deployPreview(
      adapter,
      { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence: evidenceOf(fixture) },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.ok(created.preview !== undefined);
    calls.length = 0;
    const refused = await deployPreview(
      adapter,
      {
        operation: "rollback",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(fixture),
        previous: created.preview,
        expectedBuildHash: manifest.buildHash,
        approval: deployApprovalOf("maintainer", "rollback", created.preview, manifest.buildHash),
      },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.equal(refused.receipt.status, "failed");
    assert.ok(refused.receipt.problems.some((problem) => problem.code === "deploy.nothing-to-roll-back"));
    assert.deepEqual(calls, []);
  } finally {
    clean(fixture);
  }
});
