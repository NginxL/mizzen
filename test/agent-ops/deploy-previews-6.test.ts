// acc-029-deploy-previews-6: Cloudflare Pages routes follow the manifest's base path, and a route that cannot be
// verified yields a failed, retryable receipt.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeployHostPlan } from "../../src/contracts/output.ts";
import { createDeployManifest } from "../../src/outputs/deploy-manifest.ts";
import { cloudflarePages, cloudflarePagesPlan, deployRoute } from "../../src/outputs/deploy-hosts.ts";
import { deployPreview } from "../../src/outputs/deploy-host.ts";
import { clean, deployFixture, evidenceOf } from "../deploy-previews-fixture.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

test("#1937 Cloudflare Pages resolves deployment and route URLs from the base path", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const plan = cloudflarePagesPlan(manifest, { project: "docs", branch: "preview" });
    assert.equal(plan.host, "cloudflare-pages");
    assert.deepEqual(plan.settings, { branch: "preview", project: "docs" });
    assert.ok(plan.files.every((file) => file.publicPath.startsWith("/preview/pr-1/")));
    assert.equal(deployRoute("https://abc.pages.dev/", manifest.basePath), "https://abc.pages.dev/preview/pr-1/");

    const plans: DeployHostPlan[] = [];
    const adapter = cloudflarePages({
      async send(call) {
        plans.push(call.plan);
        if (call.operation === "create") return { ok: true, id: "cf-1", url: "https://abc.pages.dev/" };
        const route = deployRoute(call.previous?.url ?? "", call.plan.basePath);
        return route === "https://abc.pages.dev/preview/pr-1/"
          ? { ok: true }
          : { ok: false, message: "route missing", retryable: true };
      },
    });
    const created = await deployPreview(
      adapter,
      {
        operation: "create",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(fixture),
        target: { project: "docs", branch: "preview" },
      },
      { env: { CLOUDFLARE_API_TOKEN: "cloudflare-token" } },
    );
    assert.equal(created.receipt.url, "https://abc.pages.dev/");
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
      { env: { CLOUDFLARE_API_TOKEN: "cloudflare-token" } },
    );
    assert.equal(verified.receipt.status, "verified");
    assert.equal(verified.receipt.verified, true);
    assert.equal(plans.length, 2);
  } finally {
    clean(fixture);
  }
});

test("#1937 a failed route verification is a failed, retryable receipt", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const adapter = cloudflarePages({
      async send(call) {
        if (call.operation === "create") return { ok: true, id: "cf-1", url: "https://abc.pages.dev/" };
        return { ok: false, message: "route 404", retryable: true };
      },
    });
    const created = await deployPreview(
      adapter,
      { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence: evidenceOf(fixture) },
      { env: { CLOUDFLARE_API_TOKEN: "cloudflare-token" } },
    );
    assert.ok(created.preview !== undefined);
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
      { env: { CLOUDFLARE_API_TOKEN: "cloudflare-token" } },
    );
    assert.equal(failed.receipt.status, "failed");
    assert.equal(failed.receipt.verified, false);
    assert.equal(failed.receipt.retryable, true);
    assert.equal(failed.receipt.url, null);
  } finally {
    clean(fixture);
  }
});
