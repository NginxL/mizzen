// acc-029-deploy-previews-4: Netlify previews record the URL the host explicitly returned, and an upload or
// verification failure stays a failed outcome instead of becoming a successful publication.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeployHostPlan, DeployHostResult } from "../../src/contracts/output.ts";
import { createDeployManifest } from "../../src/outputs/deploy-manifest.ts";
import { netlify } from "../../src/outputs/deploy-hosts.ts";
import { deployPreview } from "../../src/outputs/deploy-host.ts";
import { clean, deployFixture, evidenceOf } from "../deploy-previews-fixture.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

test("#1934 Netlify records only the preview URL its host returned", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const plans: DeployHostPlan[] = [];
    const seen: string[] = [];
    const adapter = netlify({
      async send(call) {
        plans.push(call.plan);
        seen.push(call.operation);
        if (call.operation === "create") return { ok: true, id: "deploy-42", url: "https://abc123--docs.netlify.app/" };
        if (call.operation === "verify") return { ok: true };
        return { ok: true, id: "deploy-42" };
      },
    });

    const created = await deployPreview(
      adapter,
      { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence: evidenceOf(fixture), target: { project: "docs" } },
      { env: { NETLIFY_AUTH_TOKEN: "netlify-token" } },
    );
    assert.equal(created.receipt.status, "created");
    assert.equal(created.receipt.url, "https://abc123--docs.netlify.app/");
    assert.equal(created.receipt.verified, false);
    assert.equal(plans[0]?.url, undefined, "the plan does not invent a preview URL");
    assert.deepEqual(plans[0]?.settings, { site: "docs" });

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
      { env: { NETLIFY_AUTH_TOKEN: "netlify-token" } },
    );
    assert.equal(verified.receipt.status, "verified");
    assert.equal(verified.receipt.url, "https://abc123--docs.netlify.app/");
    assert.deepEqual(seen, ["create", "verify"]);
  } finally {
    clean(fixture);
  }
});

test("#1934 an upload or verification failure is a failed Netlify outcome", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    let result: DeployHostResult = { ok: false, message: "upload rejected", retryable: true };
    const adapter = netlify({
      async send(call) {
        if (call.operation === "verify") return { ok: false, message: "the upload is not served", retryable: true };
        return result;
      },
    });
    const request = {
      operation: "create" as const,
      manifest,
      task: "docs-preview",
      commit: COMMIT,
      evidence: evidenceOf(fixture),
    };
    const refused = await deployPreview(adapter, request, { env: { NETLIFY_AUTH_TOKEN: "netlify-token" } });
    assert.equal(refused.receipt.status, "failed");
    assert.equal(refused.receipt.verified, false);
    assert.equal(refused.receipt.retryable, true);
    assert.equal(refused.preview, undefined);

    result = { ok: true, id: "deploy-42", url: "https://abc123--docs.netlify.app/" };
    const created = await deployPreview(adapter, request, { env: { NETLIFY_AUTH_TOKEN: "netlify-token" } });
    assert.ok(created.preview !== undefined);
    const unverified = await deployPreview(
      adapter,
      {
        operation: "verify",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(fixture),
        previous: created.preview,
      },
      { env: { NETLIFY_AUTH_TOKEN: "netlify-token" } },
    );
    assert.equal(unverified.receipt.status, "failed");
    assert.equal(unverified.receipt.verified, false);
    assert.equal(unverified.receipt.retryable, true);
    assert.equal(unverified.preview, undefined);
  } finally {
    clean(fixture);
  }
});

test("#1934 a verify that returns another URL fails the receipt", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const adapter = netlify({
      async send(call) {
        if (call.operation === "create") return { ok: true, id: "deploy-42", url: "https://one.netlify.app/" };
        return { ok: true, url: "https://two.netlify.app/" };
      },
    });
    const created = await deployPreview(
      adapter,
      { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence: evidenceOf(fixture) },
      { env: { NETLIFY_AUTH_TOKEN: "netlify-token" } },
    );
    assert.ok(created.preview !== undefined);
    const mismatch = await deployPreview(
      adapter,
      {
        operation: "verify",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(fixture),
        previous: created.preview,
      },
      { env: { NETLIFY_AUTH_TOKEN: "netlify-token" } },
    );
    assert.equal(mismatch.receipt.status, "failed");
    assert.ok(mismatch.receipt.problems.some((problem) => problem.code === "deploy.url-mismatch"));
  } finally {
    clean(fixture);
  }
});
