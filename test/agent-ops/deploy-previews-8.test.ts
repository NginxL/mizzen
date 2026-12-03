// acc-029-deploy-previews-8: one preview build produces one stable review comment with its verified URL, changed
// pages, coverage, and failed checks, so an authorized consumer can update the same comment on every run.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeployHostAdapter, DeployReceipt } from "../../src/contracts/output.ts";
import { createDeployManifest } from "../../src/outputs/deploy-manifest.ts";
import { deployPreview } from "../../src/outputs/deploy-host.ts";
import { PREVIEW_COMMENT_MARKER, previewComment } from "../../src/outputs/preview-comment.ts";
import { hashOf } from "../../src/outputs/build-hash.ts";
import { clean, deployFixture, evidenceOf } from "../deploy-previews-fixture.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const URL = "https://preview.host.example/deploys/42/";

function adapter(): DeployHostAdapter {
  return {
    name: "fake",
    version: 1,
    credentialEnv: "FAKE_TOKEN",
    operations: ["create", "verify"],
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
    create: async () => ({ ok: true, id: "preview-1", url: URL }),
    update: async () => ({ ok: true, id: "preview-1", url: URL }),
    verify: async () => ({ ok: true }),
    rollback: async () => ({ ok: true, id: "preview-1", url: URL }),
    delete: async () => ({ ok: true, id: "preview-1" }),
  };
}

test("#1941 one build produces one stable comment with its URL, pages, coverage, and failed checks", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: COMMIT,
    });
    const created = await deployPreview(
      adapter(),
      { operation: "create", manifest, task: "docs-preview", commit: COMMIT, evidence: evidenceOf(fixture) },
      { env: { FAKE_TOKEN: "token" } },
    );
    assert.ok(created.preview !== undefined);
    const verified = await deployPreview(
      adapter(),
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

    const input = {
      receipt: verified.receipt,
      changedPages: ["/guide/b/", "/guide/a/", "/guide/b/"],
      coverage: { pages: 4, covered: 3 },
      failedChecks: ["link-check", "spelling", "link-check"],
    };
    const first = previewComment(input);
    assert.equal(first.marker, PREVIEW_COMMENT_MARKER);
    assert.ok(first.body.startsWith(PREVIEW_COMMENT_MARKER));
    assert.match(first.body, new RegExp(URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(first.body, /0123456789abcdef0123456789abcdef01234567/);
    assert.match(first.body, new RegExp(manifest.buildHash));
    assert.match(first.body, /docs-preview/);
    assert.match(first.body, /- `\/guide\/a\/`\n- `\/guide\/b\/`/, "changed pages are deduplicated and sorted");
    assert.match(first.body, /\*\*Coverage:\*\* 3\/4 pages \(75%\)/);
    assert.match(first.body, /\*\*Failed checks:\*\* 2\n- link-check\n- spelling/);
    assert.equal(first.hash, hashOf(first.body));
    assert.match(first.hash, /^[0-9a-f]{64}$/);

    const again = previewComment({ ...input, changedPages: [...input.changedPages].reverse() });
    assert.deepEqual(again, first, "the same build gives the same payload regardless of input order");

    const changed = previewComment({ ...input, coverage: { pages: 4, covered: 4 } });
    assert.notEqual(changed.hash, first.hash);
    assert.match(changed.body, /4\/4 pages \(100%\)/);

    const clamped = previewComment({ ...input, coverage: { pages: 2, covered: 9 } });
    assert.match(clamped.body, /2\/2 pages \(100%\)/, "coverage cannot exceed the page count");
  } finally {
    clean(fixture);
  }
});

test("#1941 an unverified receipt contributes no URL to the comment", () => {
  const receipt: DeployReceipt = {
    version: 1,
    operation: "create",
    host: "fake",
    preview: "preview-1",
    status: "created",
    url: URL,
    commit: COMMIT,
    buildHash: "a".repeat(64),
    task: "docs-preview",
    verified: false,
    retryable: false,
    problems: [],
  };
  const comment = previewComment({ receipt, changedPages: [], coverage: { pages: 0, covered: 0 }, failedChecks: [] });
  assert.doesNotMatch(comment.body, new RegExp(URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(comment.body, /not verified/);
  assert.match(comment.body, /0\/0 pages \(100%\)/);
});
