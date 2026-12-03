// acc-029-deploy-previews-3: the manifest maps to a GitHub Pages publication whose base path and page assets a
// consumer harness can verify without guessing a file's public address.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeployHostPlan } from "../../src/contracts/output.ts";
import { createDeployManifest } from "../../src/outputs/deploy-manifest.ts";
import {
  deployPublicPath,
  deployRoute,
  githubPages,
  githubPagesPlan,
  type DeployHostTransport,
} from "../../src/outputs/deploy-hosts.ts";
import { deployPreview } from "../../src/outputs/deploy-host.ts";
import { clean, deployFixture, evidenceOf } from "../deploy-previews-fixture.ts";

/** A fake GitHub Pages host that records what it published and checks every expected public path on verify. */
function pagesHost(): { transport: DeployHostTransport; published: Map<string, string>; plans: DeployHostPlan[] } {
  const published = new Map<string, string>();
  const plans: DeployHostPlan[] = [];
  return {
    published,
    plans,
    transport: {
      async send(call) {
        plans.push(call.plan);
        if (call.operation === "create" || call.operation === "update") {
          for (const file of call.plan.files) published.set(file.publicPath, file.sha256);
          return { ok: true, id: "pages-1" };
        }
        if (call.operation === "verify") {
          const missing = call.plan.files.filter((file) => published.get(file.publicPath) !== file.sha256);
          return missing.length === 0
            ? { ok: true }
            : { ok: false, message: `missing ${missing.map((file) => file.publicPath).join(", ")}` };
        }
        if (call.operation === "delete") {
          published.clear();
          return { ok: true, id: "pages-1" };
        }
        return { ok: true, id: "pages-1" };
      },
    },
  };
}

test("#1933 GitHub Pages maps compatible files and base paths to public paths", async () => {
  const fixture = await deployFixture({
    pages: {
      "index.md": "---\ntitle: Home\nlayout: doc\n---\n\nHello.\n",
      "guide/setup.md": "---\ntitle: Setup\nlayout: doc\n---\n\nInstall.\n",
      "assets/logo.svg": "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>\n",
    },
  });
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: "0123456789abcdef0123456789abcdef01234567",
    });
    const plan = githubPagesPlan(manifest, { repository: "velella-sh/docs", branch: "main" });
    assert.equal(plan.host, "github-pages");
    assert.equal(plan.basePath, "/preview/pr-1");
    assert.deepEqual(plan.settings, { branch: "main", repository: "velella-sh/docs" });
    assert.equal(plan.url, "https://velella-sh.github.io/docs/preview/pr-1/");
    const paths = plan.files.map((file) => file.publicPath);
    assert.ok(paths.includes("/preview/pr-1/index.html"), paths.join(","));
    assert.ok(paths.includes("/preview/pr-1/guide/setup/index.html"), paths.join(","));
    assert.ok(paths.includes("/preview/pr-1/assets/logo.svg"), "a static asset keeps its path under the base");
    assert.ok(paths.every((path) => path.startsWith("/preview/pr-1/")));
    assert.equal(deployPublicPath("", "index.html"), "/index.html");
    assert.equal(deployRoute("https://example.test/", "/preview/pr-1"), "https://example.test/preview/pr-1/");

    const { transport, published, plans } = pagesHost();
    const adapter = githubPages(transport);
    const created = await deployPreview(
      adapter,
      {
        operation: "create",
        manifest,
        task: "docs-preview",
        commit: "0123456789abcdef0123456789abcdef01234567",
        evidence: evidenceOf(fixture),
        target: { repository: "velella-sh/docs", branch: "main" },
      },
      { env: { GITHUB_TOKEN: "github-token" } },
    );
    assert.equal(created.receipt.status, "created");
    assert.equal(created.receipt.url, "https://velella-sh.github.io/docs/preview/pr-1/");
    assert.equal(created.receipt.verified, false);
    assert.ok(published.has("/preview/pr-1/index.html"));
    assert.ok(published.has("/preview/pr-1/assets/logo.svg"));

    assert.ok(created.preview !== undefined);
    const verified = await deployPreview(
      adapter,
      {
        operation: "verify",
        manifest,
        task: "docs-preview",
        commit: "0123456789abcdef0123456789abcdef01234567",
        evidence: evidenceOf(fixture),
        previous: created.preview,
        target: { repository: "velella-sh/docs", branch: "main" },
      },
      { env: { GITHUB_TOKEN: "github-token" } },
    );
    assert.equal(verified.receipt.status, "verified");
    assert.equal(verified.receipt.verified, true);
    assert.equal(plans.at(-1)?.files.length, manifest.files.length, "verification checks every published file");
  } finally {
    clean(fixture);
  }
});

test("#1933 GitHub Pages leaves the URL out when no repository names it", async () => {
  const fixture = await deployFixture();
  try {
    const manifest = createDeployManifest({
      basePath: fixture.basePath,
      evidence: evidenceOf(fixture),
      environment: "preview",
      visibility: "preview",
      commit: "0123456789abcdef0123456789abcdef01234567",
    });
    const plan = githubPagesPlan(manifest);
    assert.equal(plan.url, undefined, "the adapter never guesses a deployment address");
    assert.deepEqual(plan.settings, {});
    assert.equal(githubPagesPlan(manifest, { project: "not-a-repository" }).url, undefined);
  } finally {
    clean(fixture);
  }
});
