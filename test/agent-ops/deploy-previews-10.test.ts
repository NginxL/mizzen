// acc-029-deploy-previews / acc-029-deploy-previews-10: every host adapter runs against a fake host from the compiled
// package, using a real build artifact, and a missing credential or an unexecuted verification never passes. The
// package is compiled into a temporary folder, so this exercises what a consumer installs and not the test sources.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DeployHostResult, DeployOperation, DeployTarget } from "../../src/contracts/output.ts";
import type { DeployHostTransport } from "../../src/outputs/deploy-hosts.ts";
import { clean, deployFixture, evidenceOf } from "../deploy-previews-fixture.ts";

const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

let compiled: string;

before(() => {
  compiled = mkdtempSync(join(tmpdir(), "deploy-package-"));
  execFileSync(
    process.execPath,
    [join(PACKAGE, "node_modules", "typescript", "bin", "tsc"), "-p", join(PACKAGE, "tsconfig.build.json"), "--outDir", compiled],
    { cwd: PACKAGE, stdio: "pipe" },
  );
  writeFileSync(join(compiled, "package.json"), '{"type":"module"}\n');
});

after(() => rmSync(compiled, { recursive: true, force: true }));

/** Loads one module from the compiled package, as a consumer installs it. */
async function installed<T>(path: string): Promise<T> {
  return (await import(pathToFileURL(join(compiled, path)).href)) as T;
}

/** A fake host for one adapter: it records each call and returns the URL its settings or name imply. */
function fakeHost(name: string, calls: DeployOperation[] = []): DeployHostTransport {
  return {
    async send(call) {
      calls.push(call.operation);
      if (call.operation === "create" || call.operation === "update") {
        return { ok: true, id: `${name}-1`, url: `https://${name}.example/deploys/1/` } satisfies DeployHostResult;
      }
      return { ok: true, id: `${name}-1` } satisfies DeployHostResult;
    },
  };
}

test("#1946 every adapter publishes and verifies a real build through the compiled package", async () => {
  const hosts = await installed<typeof import("../../src/outputs/deploy-hosts.ts")>("outputs/deploy-hosts.js");
  const deploy = await installed<typeof import("../../src/outputs/deploy-host.ts")>("outputs/deploy-host.js");
  const manifests = await installed<typeof import("../../src/outputs/deploy-manifest.ts")>("outputs/deploy-manifest.js");
  const comments = await installed<typeof import("../../src/outputs/preview-comment.ts")>("outputs/preview-comment.js");

  const fixture = await deployFixture();
  try {
    const manifest = manifests.createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
      headers: [{ path: "/*", headers: [{ name: "X-Robots-Tag", value: "noindex" }] }],
    });
    assert.ok(manifest.files.some((file) => file.path === "index.html"), "the artifact is a real build");
    const evidence = evidenceOf(fixture);
    assert.deepEqual(manifests.preflightDeploy(manifest, evidence).problems, []);

    const cases: readonly [string, (transport: DeployHostTransport) => import("../../src/contracts/output.ts").DeployHostAdapter, string, DeployTarget][] = [
      ["github-pages", hosts.githubPages, "GITHUB_TOKEN", { repository: "velella-sh/docs" }],
      ["netlify", hosts.netlify, "NETLIFY_AUTH_TOKEN", { project: "docs" }],
      ["vercel", hosts.vercel, "VERCEL_TOKEN", { project: "docs", target: "preview" }],
      ["cloudflare-pages", hosts.cloudflarePages, "CLOUDFLARE_API_TOKEN", { project: "docs", branch: "preview" }],
    ];

    for (const [name, factory, tokenEnv, target] of cases) {
      const calls: DeployOperation[] = [];
      const adapter = factory(fakeHost(name, calls));
      assert.equal(adapter.name, name);
      assert.equal(adapter.credentialEnv, tokenEnv);
      assert.deepEqual(adapter.operations, ["create", "update", "verify", "rollback", "delete"]);

      const created = await deploy.deployPreview(
        adapter,
        { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence, target },
        { env: { [tokenEnv]: `${name}-token` } },
      );
      assert.equal(created.receipt.status, "created", name);
      assert.ok(created.receipt.url !== null, `${name} records the URL its host returned`);
      assert.equal(created.receipt.verified, false, name);
      assert.equal(deploy.previewSnapshot(created.receipt).url, null, `${name} exposes the missing verification`);
      assert.deepEqual(calls, ["create"], name);

      assert.ok(created.preview !== undefined, name);
      const verified = await deploy.deployPreview(
        adapter,
        {
          operation: "verify",
          manifest,
          task: "docs-preview",
          commit: COMMIT,
          evidence,
          previous: created.preview,
          target,
        },
        { env: { [tokenEnv]: `${name}-token` } },
      );
      assert.equal(verified.receipt.status, "verified", name);
      assert.equal(verified.receipt.verified, true, name);
      assert.equal(deploy.previewSnapshot(verified.receipt).url, verified.receipt.url, name);
      assert.deepEqual(calls, ["create", "verify"], name);

      const comment = comments.previewComment({
        receipt: verified.receipt,
        changedPages: ["/guide/setup/"],
        coverage: { pages: 2, covered: 2 },
        failedChecks: [],
      });
      assert.ok(comment.body.includes(verified.receipt.url!), `${name} comment carries the receipt URL`);

      const denied = await deploy.deployPreview(
        adapter,
        { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence, target },
        { env: {} },
      );
      assert.equal(denied.receipt.status, "failed", name);
      assert.equal(denied.receipt.verified, false, name);
      assert.deepEqual(
        denied.receipt.problems.map((problem) => problem.code),
        ["deploy.credentials"],
        `${name} refuses before the host call`,
      );
      assert.deepEqual(calls, ["create", "verify"], `${name} made no call without authorization`);
      assert.equal(denied.preview, undefined);
    }
  } finally {
    clean(fixture);
  }
});

test("#1946 an upload that was never verified never becomes a passing evidence record", async () => {
  const hosts = await installed<typeof import("../../src/outputs/deploy-hosts.ts")>("outputs/deploy-hosts.js");
  const deploy = await installed<typeof import("../../src/outputs/deploy-host.ts")>("outputs/deploy-host.js");
  const manifests = await installed<typeof import("../../src/outputs/deploy-manifest.ts")>("outputs/deploy-manifest.js");

  const fixture = await deployFixture();
  try {
    const manifest = manifests.createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const calls: DeployOperation[] = [];
    const adapter = hosts.netlify(fakeHost("netlify", calls));
    const uploaded = await deploy.deployPreview(
      adapter,
      {
        operation: "create",
        manifest,
        task: "docs-preview",
        commit: COMMIT,
        evidence: evidenceOf(fixture),
      },
      { env: { NETLIFY_AUTH_TOKEN: "netlify-token" } },
    );
    assert.equal(uploaded.receipt.status, "created");
    const snapshot = deploy.previewSnapshot(uploaded.receipt);
    assert.equal(snapshot.url, null);
    assert.equal(snapshot.verified, false);
    assert.deepEqual(calls, ["create"], "nothing was verified");
  } finally {
    clean(fixture);
  }
});
