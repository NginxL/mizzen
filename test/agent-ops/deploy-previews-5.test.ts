// acc-029-deploy-previews-5: Vercel takes an explicit project, target, and alias, and neither the manifest nor the
// build output ever carries the credential the adapter receives.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { DeployHostPlan } from "../../src/contracts/output.ts";
import { createDeployManifest } from "../../src/outputs/deploy-manifest.ts";
import { vercel } from "../../src/outputs/deploy-hosts.ts";
import { deployPreview } from "../../src/outputs/deploy-host.ts";
import { clean, deployFixture, evidenceOf } from "../deploy-previews-fixture.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const TOKEN = "vercel-token-never-written";

test("#1936 Vercel target selection and alias come from explicit settings", async () => {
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
    const adapter = vercel({
      async send(call) {
        plans.push(call.plan);
        return { ok: true, id: "dpl_1", url: "https://docs-git-main.vercel.app/" };
      },
    });

    const previewDeploy = await deployPreview(
      adapter,
      {
        operation: "create",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(fixture),
        target: { project: "docs", alias: "preview.docs.example" },
      },
      { env: { VERCEL_TOKEN: TOKEN } },
    );
    assert.deepEqual(plans[0]?.settings, { alias: "preview.docs.example", project: "docs", target: "preview" });
    assert.equal(previewDeploy.receipt.url, "https://docs-git-main.vercel.app/");

    const production = await deployPreview(
      adapter,
      {
        operation: "create",
        manifest,
        task: "docs-release",
        commit: COMMIT,
        evidence: evidenceOf(fixture),
        target: { project: "docs", target: "production", alias: "docs.example" },
      },
      { env: { VERCEL_TOKEN: TOKEN } },
    );
    assert.deepEqual(plans[1]?.settings, { alias: "docs.example", project: "docs", target: "production" });
    assert.equal(production.receipt.status, "created");

    const noTarget = await deployPreview(
      adapter,
      { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence: evidenceOf(fixture), target: { project: "docs" } },
      { env: { VERCEL_TOKEN: TOKEN } },
    );
    assert.deepEqual(plans[2]?.settings, { project: "docs", target: "preview" }, "preview is the default target");
    assert.equal(noTarget.receipt.status, "created");
  } finally {
    clean(fixture);
  }
});

test("#1936 neither the manifest nor the build output contains the credential", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const adapter = vercel({ async send() { return { ok: true, id: "dpl_1", url: "https://docs.vercel.app/" }; } });
    const outcome = await deployPreview(
      adapter,
      { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence: evidenceOf(fixture) },
      { env: { VERCEL_TOKEN: TOKEN } },
    );
    assert.equal(outcome.receipt.status, "created");

    const texts = [JSON.stringify(manifest), JSON.stringify(outcome)];
    for (const path of Object.keys(fixture.record.files)) texts.push(readFileSync(join(fixture.out, path), "utf8"));
    texts.push(readFileSync(join(fixture.out, ".mizzen", "manifest.json"), "utf8"));
    for (const text of texts) assert.doesNotMatch(text, new RegExp(TOKEN));
  } finally {
    clean(fixture);
  }
});
