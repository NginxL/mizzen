// acc-029-deploy-previews-2: a versioned adapter runs create, update, verify, rollback, and delete, and reads its
// credential only from the explicit runtime environment. A fake adapter proves the lifecycle without leaking it.
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  DeployHostAdapter,
  DeployHostCall,
  DeployHostPlan,
  DeployHostResult,
  DeployManifest,
  DeployOperation,
  DeployRequest,
} from "../../src/contracts/output.ts";
import { createDeployManifest } from "../../src/outputs/deploy-manifest.ts";
import { deployCredential, deployPreview } from "../../src/outputs/deploy-host.ts";
import { clean, deployFixture, evidenceOf } from "../deploy-previews-fixture.ts";

const TOKEN = "secret-token-never-in-an-artifact";

interface FakeState {
  readonly calls: DeployOperation[];
  readonly credentials: string[];
  url: string;
  verifyOk: boolean;
  verifyRetryable: boolean;
  throwOnUpdate: boolean;
  rolledBackTo: string | undefined;
  deleted: boolean;
}

/** A fake host: it records every call and returns an explicitly configured URL, never a guessed one. */
function fakeHost(): { adapter: DeployHostAdapter; state: FakeState } {
  const state: FakeState = {
    calls: [],
    credentials: [],
    url: "https://preview.host.example/deploys/7/",
    verifyOk: true,
    verifyRetryable: true,
    throwOnUpdate: false,
    rolledBackTo: undefined,
    deleted: false,
  };
  const plan = (manifest: DeployManifest): DeployHostPlan => ({
    host: "fake",
    basePath: manifest.basePath,
    files: manifest.files.map((file) => ({
      path: file.path,
      publicPath: `${manifest.basePath}/${file.path}`,
      sha256: file.sha256,
    })),
    redirects: manifest.redirects,
    headers: manifest.headers,
    settings: { project: "fake-project" },
  });
  const call = (operation: DeployOperation, input: DeployHostCall): DeployHostResult => {
    state.calls.push(operation);
    state.credentials.push(input.credential);
    switch (operation) {
      case "create":
      case "update":
        if (operation === "update" && state.throwOnUpdate) throw new Error(`host refused ${input.credential}`);
        return { ok: true, id: "preview-1", url: state.url };
      case "verify":
        return state.verifyOk
          ? { ok: true, url: state.url }
          : { ok: false, message: "the preview does not serve this build", retryable: state.verifyRetryable };
      case "rollback":
        state.rolledBackTo = input.previous?.buildHash;
        return { ok: true, id: "preview-1", url: state.url };
      case "delete":
        state.deleted = true;
        return { ok: true, id: "preview-1" };
    }
  };
  return {
    state,
    adapter: {
      name: "fake",
      version: 1,
      credentialEnv: "FAKE_DEPLOY_TOKEN",
      operations: ["create", "update", "verify", "rollback", "delete"],
      plan,
      create: async (input) => call("create", input),
      update: async (input) => call("update", input),
      verify: async (input) => call("verify", input),
      rollback: async (input) => call("rollback", input),
      delete: async (input) => call("delete", input),
    },
  };
}

function manifestOf(fixture: Awaited<ReturnType<typeof deployFixture>>): DeployManifest {
  return createDeployManifest({
    basePath: fixture.basePath,
    evidence: evidenceOf(fixture),
    environment: "preview",
    visibility: "preview",
    commit: "0123456789abcdef0123456789abcdef01234567",
  });
}

function requestOf(manifest: DeployManifest, evidence: ReturnType<typeof evidenceOf>, overrides: Partial<DeployRequest> = {}): DeployRequest {
  return {
    operation: "create",
    manifest,
    task: "docs-preview",
    commit: "0123456789abcdef0123456789abcdef01234567",
    evidence,
    ...overrides,
  };
}

function previewOf(outcome: Awaited<ReturnType<typeof deployPreview>>) {
  assert.ok(outcome.preview !== undefined);
  return outcome.preview;
}

test("#1924 create, verify, update, rollback, and delete run through one fake adapter", async () => {
  const first = await deployFixture();
  const second = await deployFixture({ pages: { "index.md": "---\ntitle: Home\nlayout: doc\n---\n\nChanged.\n" } });
  try {
    const { adapter, state } = fakeHost();
    const current = manifestOf(first);
    const evidence = evidenceOf(first);

    const created = await deployPreview(adapter, requestOf(current, evidence), { env: { FAKE_DEPLOY_TOKEN: TOKEN } });
    assert.equal(created.receipt.status, "created");
    assert.equal(created.receipt.url, state.url, "the receipt records the URL the host returned");
    assert.equal(created.receipt.verified, false, "a created deployment is not verified yet");
    assert.equal(created.preview?.verified, false);
    assert.deepEqual(state.calls, ["create"]);

    const verified = await deployPreview(
      adapter,
      requestOf(current, evidence, { operation: "verify", previous: previewOf(created) }),
      { env: { FAKE_DEPLOY_TOKEN: TOKEN } },
    );
    assert.equal(verified.receipt.status, "verified");
    assert.equal(verified.receipt.verified, true);
    assert.equal(verified.preview?.url, state.url);

    const updated = await deployPreview(
      adapter,
      requestOf(current, evidence, { operation: "update", previous: previewOf(verified) }),
      { env: { FAKE_DEPLOY_TOKEN: TOKEN } },
    );
    assert.equal(updated.receipt.status, "updated");
    assert.equal(updated.receipt.verified, false, "an update needs its own verification");

    const older = manifestOf(second);
    const rolledBack = await deployPreview(
      adapter,
      requestOf(older, evidenceOf(second), {
        operation: "rollback",
        previous: previewOf(verified),
        expectedBuildHash: current.buildHash,
        approval: { approvedBy: "maintainer", operation: "rollback", preview: "preview-1", buildHash: current.buildHash },
      }),
      { env: { FAKE_DEPLOY_TOKEN: TOKEN } },
    );
    assert.equal(rolledBack.receipt.status, "rolled-back");
    assert.equal(rolledBack.receipt.previousBuildHash, current.buildHash);
    assert.equal(state.rolledBackTo, current.buildHash);

    const deleted = await deployPreview(
      adapter,
      requestOf(current, evidence, {
        operation: "delete",
        previous: previewOf(verified),
        expectedBuildHash: current.buildHash,
        approval: { approvedBy: "maintainer", operation: "delete", preview: "preview-1", buildHash: current.buildHash },
      }),
      { env: { FAKE_DEPLOY_TOKEN: TOKEN } },
    );
    assert.equal(deleted.receipt.status, "deleted");
    assert.equal(deleted.preview, undefined);
    assert.equal(state.deleted, true);

    assert.deepEqual(state.calls, ["create", "verify", "update", "rollback", "delete"]);
    assert.deepEqual(state.credentials, Array(5).fill(TOKEN), "the adapter sees the credential the runtime supplied");
    const artifacts = JSON.stringify([created, verified, updated, rolledBack, deleted]);
    assert.doesNotMatch(artifacts, new RegExp(TOKEN), "no receipt or preview carries the credential");
  } finally {
    clean(first);
    clean(second);
  }
});

test("#1924 a missing credential refuses the step before any host call", async () => {
  const fixture = await deployFixture();
  try {
    const { adapter, state } = fakeHost();
    const outcome = await deployPreview(adapter, requestOf(manifestOf(fixture), evidenceOf(fixture)), { env: {} });
    assert.equal(outcome.receipt.status, "failed");
    assert.equal(outcome.receipt.retryable, false);
    assert.deepEqual(
      outcome.receipt.problems.map((problem) => problem.code),
      ["deploy.credentials"],
    );
    assert.deepEqual(state.calls, []);
    assert.equal(deployCredential(adapter, { FAKE_DEPLOY_TOKEN: "" }), undefined, "an empty variable is missing");
    assert.equal(deployCredential(adapter, { FAKE_DEPLOY_TOKEN: TOKEN }), TOKEN);
  } finally {
    clean(fixture);
  }
});

test("#1924 a failed verification or a wrong snapshot never becomes a passing result", async () => {
  const first = await deployFixture();
  const second = await deployFixture({ pages: { "index.md": "---\ntitle: Home\nlayout: doc\n---\n\nOther.\n" } });
  try {
    const { adapter, state } = fakeHost();
    const current = manifestOf(first);
    const created = await deployPreview(adapter, requestOf(current, evidenceOf(first)), { env: { FAKE_DEPLOY_TOKEN: TOKEN } });

    state.verifyOk = false;
    const failed = await deployPreview(
      adapter,
      requestOf(current, evidenceOf(first), { operation: "verify", previous: previewOf(created) }),
      { env: { FAKE_DEPLOY_TOKEN: TOKEN } },
    );
    assert.equal(failed.receipt.status, "failed");
    assert.equal(failed.receipt.verified, false);
    assert.equal(failed.receipt.retryable, true);
    assert.equal(failed.preview, undefined);

    const wrong = await deployPreview(
      adapter,
      requestOf(manifestOf(second), evidenceOf(second), { operation: "verify", previous: previewOf(created) }),
      { env: { FAKE_DEPLOY_TOKEN: TOKEN } },
    );
    assert.equal(wrong.receipt.status, "failed");
    assert.ok(wrong.receipt.problems.some((problem) => problem.code === "deploy.build-hash"));
  } finally {
    clean(first);
    clean(second);
  }
});

test("#1924 a host error is redacted before it enters a receipt", async () => {
  const fixture = await deployFixture();
  try {
    const { adapter, state } = fakeHost();
    state.throwOnUpdate = true;
    const current = manifestOf(fixture);
    const created = await deployPreview(adapter, requestOf(current, evidenceOf(fixture)), { env: { FAKE_DEPLOY_TOKEN: TOKEN } });
    const outcome = await deployPreview(
      adapter,
      requestOf(current, evidenceOf(fixture), { operation: "update", previous: previewOf(created) }),
      { env: { FAKE_DEPLOY_TOKEN: TOKEN } },
    );
    assert.equal(outcome.receipt.status, "failed");
    assert.equal(outcome.receipt.retryable, true);
    const text = JSON.stringify(outcome);
    assert.match(text, /\[redacted\]/);
    assert.doesNotMatch(text, new RegExp(TOKEN));
  } finally {
    clean(fixture);
  }
});
