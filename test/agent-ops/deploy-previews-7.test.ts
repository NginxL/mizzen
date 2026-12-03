// acc-029-deploy-previews-7: a preview receipt binds the host's URL to the commit, build hash, and task, and a report
// reads that URL only after verification, exposing a missing check instead of guessing a preview name.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeployHostAdapter, DeployReceipt } from "../../src/contracts/output.ts";
import { createDeployManifest } from "../../src/outputs/deploy-manifest.ts";
import { deployPreview, previewSnapshot } from "../../src/outputs/deploy-host.ts";
import { clean, deployFixture, evidenceOf } from "../deploy-previews-fixture.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const URL = "https://preview.host.example/deploys/42/";

test("#1938 a verified receipt is the only source of a preview URL", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    let verifyOk = true;
    const adapter: DeployHostAdapter = {
      name: "fake",
      version: 1,
      credentialEnv: "FAKE_TOKEN",
      operations: ["create", "verify"],
      plan: (value) => ({
        host: "fake",
        basePath: value.basePath,
        files: value.files.map((file) => ({
          path: file.path,
          publicPath: `${value.basePath}/${file.path}`,
          sha256: file.sha256,
        })),
        redirects: value.redirects,
        headers: value.headers,
        settings: {},
      }),
      create: async () => ({ ok: true, id: "preview-1", url: URL }),
      update: async () => ({ ok: true, id: "preview-1", url: URL }),
      verify: async () => (verifyOk ? { ok: true } : { ok: false, message: "not uploaded", retryable: true }),
      rollback: async () => ({ ok: true, id: "preview-1", url: URL }),
      delete: async () => ({ ok: true, id: "preview-1" }),
    };

    const created = await deployPreview(
      adapter,
      { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence: evidenceOf(fixture) },
      { env: { FAKE_TOKEN: "token" } },
    );
    const before = previewSnapshot(created.receipt);
    assert.equal(created.receipt.url, URL);
    assert.equal(before.url, null, "an unverified upload yields no preview URL");
    assert.equal(before.verified, false);
    assert.equal(before.buildHash, manifest.buildHash);
    assert.equal(before.commit, COMMIT);
    assert.equal(before.task, "docs-preview");

    assert.ok(created.preview !== undefined);
    const verified = await deployPreview(
      adapter,
      {
        operation: "verify",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(fixture),
        previous: created.preview,
      },
      { env: { FAKE_TOKEN: "token" } },
    );
    const after = previewSnapshot(verified.receipt);
    assert.equal(after.url, URL);
    assert.equal(after.verified, true);
    assert.deepEqual(
      { buildHash: after.buildHash, commit: after.commit, task: after.task },
      { buildHash: manifest.buildHash, commit: COMMIT, task: "docs-preview" },
    );

    verifyOk = false;
    const failed = await deployPreview(
      adapter,
      {
        operation: "verify",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(fixture),
        previous: created.preview,
      },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.equal(previewSnapshot(failed.receipt).url, null);
    assert.equal(previewSnapshot(failed.receipt).verified, false);
  } finally {
    clean(fixture);
  }
});

test("#1938 a report takes the URL from the receipt and nothing else", () => {
  const receipt: DeployReceipt = {
    version: 1,
    operation: "verify",
    host: "netlify",
    preview: "deploy-9",
    status: "verified",
    url: "https://returned.example/",
    commit: COMMIT,
    buildHash: "a".repeat(64),
    task: "docs-preview",
    verified: true,
    retryable: false,
    problems: [],
  };
  assert.equal(previewSnapshot(receipt).url, "https://returned.example/");
  assert.equal(previewSnapshot({ ...receipt, url: null }).url, null);
  assert.equal(previewSnapshot({ ...receipt, verified: false }).url, null, "a receipt cannot claim a URL without a check");
  assert.equal(previewSnapshot({ ...receipt, status: "deleted" }).url, null, "a deleted preview has no address");
  const { preview: _preview, ...withoutPreview } = receipt;
  assert.equal(previewSnapshot(withoutPreview).preview, undefined);
});
