// acc-029-deploy-previews-1: a versioned manifest names base path, build hash, file digests, redirects, headers,
// visibility, and environment, and preflight refuses an unverified or inconsistent build.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeployManifest } from "../../src/contracts/output.ts";
import {
  createDeployManifest,
  DEPLOY_MANIFEST_VERSION,
  parseDeployManifest,
  preflightDeploy,
} from "../../src/outputs/deploy-manifest.ts";
import { clean, deployFixture, evidenceOf } from "../deploy-previews-fixture.ts";

test("#1919 a manifest binds the verified build, base path, digests, redirects, headers, and environment", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: "/preview/pr-1/",
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: "0123456789abcdef0123456789abcdef01234567",
      redirects: [{ from: "/old/", to: "/new/", status: 301 }],
      headers: [
        { path: "/assets/*", headers: [{ name: "Cache-Control", value: "public, max-age=31536000" }] },
        { path: "/*", headers: [{ name: "X-Robots-Tag", value: "noindex" }] },
      ],
    });
    assert.equal(manifest.version, DEPLOY_MANIFEST_VERSION);
    assert.equal(manifest.basePath, "/preview/pr-1", "the base path is recorded without a trailing slash");
    assert.equal(manifest.buildHash, fixture.record.hash);
    assert.equal(manifest.environment, "preview");
    assert.equal(manifest.visibility, "preview");
    assert.deepEqual(manifest.redirects, [{ from: "/old/", to: "/new/", status: 301 }]);
    assert.deepEqual(
      manifest.headers.map((rule) => rule.path),
      ["/*", "/assets/*"],
      "header rules are sorted by path",
    );
    assert.deepEqual(
      manifest.files.map((file) => file.path),
      [...manifest.files.map((file) => file.path)].sort(),
      "files are sorted by path",
    );
    assert.ok(manifest.files.some((file) => file.path === "index.html"));
    assert.deepEqual(preflightDeploy(manifest, evidenceOf(fixture)).problems, []);

    const roundTrip = parseDeployManifest(JSON.parse(JSON.stringify(manifest)));
    assert.deepEqual(roundTrip.problems, []);
    assert.deepEqual(roundTrip.manifest, manifest, "the manifest survives JSON without changing");
  } finally {
    clean(fixture);
  }
});

test("#1919 preflight refuses a build that was never verified", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
    });
    const refused = preflightDeploy(manifest);
    assert.equal(refused.ok, false);
    assert.deepEqual(
      refused.problems.map((problem) => problem.code),
      ["deploy.unverified"],
    );
  } finally {
    clean(fixture);
  }
});

test("#1919 preflight refuses a manifest that differs from the verified build", async () => {
  const fixture = await deployFixture();
  try {
    const good = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
    });
    const digest = good.files[0]!.sha256;

    const cases: readonly [string, DeployManifest, string][] = [
      ["a different build hash", { ...good, buildHash: "0".repeat(64) }, "deploy.build-hash"],
      [
        "a changed file digest",
        { ...good, files: good.files.map((file, index) => (index === 0 ? { ...file, sha256: "0".repeat(64) } : file)) },
        "deploy.file-digest",
      ],
      ["a missing file", { ...good, files: good.files.slice(1) }, "deploy.file-extra"],
      [
        "an extra file",
        { ...good, files: [...good.files, { path: "invented.html", sha256: digest }] },
        "deploy.file-missing",
      ],
      ["a preview that claims to be public", { ...good, visibility: "public" }, "deploy.visibility"],
    ];
    for (const [label, manifest, code] of cases) {
      const result = preflightDeploy(manifest, evidenceOf(fixture));
      assert.equal(result.ok, false, label);
      assert.ok(
        result.problems.some((problem) => problem.code === code),
        `${label}: ${result.problems.map((problem) => problem.code).join(",")}`,
      );
    }

    const inconsistent = preflightDeploy(good, { ...evidenceOf(fixture), hash: "0".repeat(64) });
    assert.ok(inconsistent.problems.some((problem) => problem.code === "deploy.evidence-hash"));
  } finally {
    clean(fixture);
  }
});

test("#1919 a manifest with a wrong version or unsafe path is refused", async () => {
  const fixture = await deployFixture();
  try {
    const good = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
    });
    for (const [label, value, code] of [
      ["a future version", { ...good, version: 2 }, "deploy.version"],
      ["an absolute base", { ...good, basePath: "//elsewhere" }, "deploy.base-path"],
      ["a traversing file", { ...good, files: [...good.files, { path: "../secret", sha256: "0".repeat(64) }] }, "deploy.file-path"],
      ["a duplicate file", { ...good, files: [...good.files, good.files[0]] }, "deploy.file-duplicate"],
      ["a bad redirect", { ...good, redirects: [{ from: "old", to: "/new/", status: 200 }] }, "deploy.redirect"],
      ["a bad header", { ...good, headers: [{ path: "/*", headers: [{ name: "Bad Name", value: "x" }] }] }, "deploy.header"],
    ] as const) {
      const result = parseDeployManifest(value);
      assert.equal(result.manifest, undefined, label);
      assert.ok(result.problems.some((problem) => problem.code === code), `${label}: ${result.problems.map((problem) => problem.code).join(",")}`);
    }
  } finally {
    clean(fixture);
  }
});
