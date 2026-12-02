import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

interface Step {
  readonly if?: string;
  readonly run?: string;
  readonly uses?: string;
  readonly with?: Record<string, unknown>;
}
interface Job {
  readonly if?: string;
  readonly needs?: string[];
  readonly uses?: string;
  readonly with?: Record<string, unknown>;
  readonly strategy?: { readonly matrix: { readonly shard: number[] } };
  readonly steps?: Step[];
}
interface Workflow {
  readonly on: Record<string, unknown>;
  readonly concurrency?: { readonly group: string; readonly "cancel-in-progress": string };
  readonly jobs: Record<string, Job>;
}

const workflow = (name: string): Workflow =>
  parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8")) as Workflow;

test("Pages runs Mizzen's own smoke check after deploying and keeps its report on failure", () => {
  const steps = workflow("deploy-site").jobs.deploy!.steps!;
  const deploy = steps.findIndex((step) => step.uses?.startsWith("actions/deploy-pages@"));
  const smoke = steps.findIndex((step) => step.run?.startsWith("node scripts/smoke-deployed.mjs "));
  assert.ok(deploy >= 0 && smoke > deploy);
  assert.match(steps[smoke]!.run!, /"\$GITHUB_SHA" "\$RUNNER_TEMP\/deployed\.json"$/);
  const report = steps.find((step) => step.with?.name === "deployed-smoke");
  assert.equal(report?.if, "always()");
  assert.equal(report.with?.path, "${{ runner.temp }}/deployed.json");
});

test("PR checks cover the full suite in two shards and cancel only superseded PR runs", () => {
  const ci = workflow("ci");
  assert.deepEqual(ci.jobs.test!.strategy!.matrix.shard, [1, 2]);
  assert.ok(ci.jobs.test!.steps!.some((step) => step.run === 'node --test --test-concurrency=4 --test-shard=${{ matrix.shard }}/2 "test/**/*.test.ts"'));
  assert.equal(ci.concurrency!["cancel-in-progress"], "${{ github.event_name == 'pull_request' }}");
  assert.match(ci.concurrency!.group, /github\.run_id/);
  assert.deepEqual(ci.jobs["ci-required"]!.needs, ["static", "test", "acceptance", "package", "social-images"]);
  assert.equal(ci.jobs["ci-required"]!.if, "always()");
  assert.equal(ci.jobs.coverage!.if, "github.event_name == 'push' && github.ref == 'refs/heads/main'");
  assert.ok(!("bench" in ci.jobs));
  assert.ok(ci.jobs.acceptance!.steps!.some((step) => /node scripts\/acceptance\.ts .*--mizzen bin\/mizzen\.ts/.test(step.run ?? "")));
});

test("the required check refuses failed, cancelled, or skipped dependencies", () => {
  const gate = workflow("ci").jobs["ci-required"]!;
  const command = gate.steps![0]!.run!;
  const script = /^node -e '(.+)'$/.exec(command.trim())![1]!;
  for (const result of ["success", "failure", "cancelled", "skipped"]) {
    const results = Object.fromEntries(gate.needs!.map((name) => [name, { result: "success" }]));
    results.test = { result };
    const child = spawnSync(process.execPath, ["-e", script], {
      env: { ...process.env, RESULTS: JSON.stringify(results) },
      encoding: "utf8",
    });
    assert.equal(child.status, result === "success" ? 0 : 1, child.stderr);
  }
});

test("full benchmarks are scheduled, manual, and gate publishing at the exact release ref", () => {
  const bench = workflow("benchmark");
  assert.deepEqual(Object.keys(bench.on).sort(), ["schedule", "workflow_call", "workflow_dispatch"]);
  assert.ok(bench.jobs.bench!.steps!.some((step) => step.run === "node scripts/bench-data.ts --check bench/budget.json > bench-data.json"));
  assert.equal(bench.jobs.bench!.steps![0]!.with!.ref, "${{ inputs.ref || github.sha }}");
  const release = workflow("release");
  assert.deepEqual(release.jobs.publish!.needs, ["verify", "performance"]);
  assert.equal(release.jobs.performance!.uses, "./.github/workflows/benchmark.yml");
  assert.equal(release.jobs.performance!.needs, undefined, "benchmark runs alongside verification");
  assert.equal(release.jobs.performance!.with!.ref, "refs/tags/${{ github.event.release.tag_name || inputs.tag || github.ref_name }}");
  assert.ok(release.jobs.verify!.steps!.some((step) => step.run === "npm run test:coverage"));
  const githubRelease = release.jobs["github-release"]!;
  assert.deepEqual(githubRelease.needs, ["verify", "publish"]);
  assert.match(githubRelease.if!, /needs\.publish\.result == 'success'/);
  assert.match(githubRelease.if!, /needs\.verify\.outputs\.published == 'true'/);
  assert.match(githubRelease.steps![0]!.run!, /gh release create "\$TAG" --verify-tag .*--generate-notes/);
  assert.match(githubRelease.steps![0]!.run!, /--prerelease/);
  assert.match(githubRelease.steps![0]!.run!, /--latest=false/);
  assert.doesNotMatch(githubRelease.steps![0]!.run!, /--latest(?:\s|$)/);
});

test("the release tests, checksums, and publishes one tarball", () => {
  const release = workflow("release");
  const verify = release.jobs.verify!;
  const runs = verify.steps!.map((step) => step.run ?? "").join("\n");
  assert.match(runs, /npm pack --silent --pack-destination "\$RUNNER_TEMP\/dist"/);
  assert.match(runs, /sha256sum \.\/\*\.tgz > SHA256SUMS/);
  const smoke = verify.steps!.find((step) => step.run?.includes("smoke-package.sh"))!;
  assert.match(smoke.run!, /--mizzen-tarball "\$RUNNER_TEMP"\/dist/);
  assert.match(smoke.run!, /--lateen-tarball "\$RUNNER_TEMP"\/theme/);
  const compat = verify.steps!.find((step) => step.run?.includes("release-compat.ts"))!;
  assert.match(compat.run!, /--candidate "\$RUNNER_TEMP"\/dist/);
  const install = verify.steps!.find((step) => /install-packed\.sh .*velella-mizzen-\*\.tgz/.test(step.run ?? ""))!;
  assert.ok(install, "verify installs the tarball it will publish");
  const gate = verify.steps!.find((step) => /acceptance\.ts/.test(step.run ?? ""))!;
  assert.match(gate.run!, /--release --candidate "\$GITHUB_SHA" --digest "\$digest" --tarball "\$tarball"/);
  const published = release.jobs["acceptance-published"]!;
  assert.deepEqual(published.needs, ["verify", "publish"]);
  const publishedRuns = published.steps!.map((step) => step.run ?? "").join("\n");
  assert.match(publishedRuns, /npm pack --ignore-scripts "@velella\/mizzen@\$VERSION"/);
  assert.match(publishedRuns, /"\$DIGEST" "\$tarball" \| sha256sum -c -\nbash scripts\/install-packed\.sh/);
  assert.match(publishedRuns, /acceptance\.ts/);
  assert.ok(release.jobs.publish!.steps!.some((step) => /sha256sum -c SHA256SUMS/.test(step.run ?? "")));
});

test("the GitHub release carries the tested tarball, its checksum, and a verified build provenance attestation", () => {
  const job = workflow("release").jobs["github-release"]!;
  const steps = job.steps!;
  const download = steps.find((step) => step.uses?.startsWith("actions/download-artifact@"))!;
  assert.equal(download.with!.name, "package", "the release uses the artifact verify tested, not a second build");
  const attest = steps.find((step) => step.uses?.startsWith("actions/attest-build-provenance@"))!;
  assert.match(attest.with!["subject-path"] as string, /dist\/\*\.tgz$/);
  const runs = steps.map((step) => step.run ?? "").join("\n");
  assert.doesNotMatch(runs, /npm pack|npm publish/, "the release job packs and publishes nothing");
  assert.match(runs, /sha256sum -c SHA256SUMS/);
  assert.match(runs, /gh attestation verify "\$tarball" --repo "\$GH_REPO"/);
  assert.match(runs, /gh release upload "\$TAG" "\$tarball" SHA256SUMS/);
  assert.match(runs, /GITHUB_STEP_SUMMARY/);
  for (const step of [download, attest]) assert.match(step.if ?? "", /published != 'true'/);
  const permissions = (job as { permissions?: Record<string, string> }).permissions!;
  assert.deepEqual(Object.keys(permissions).sort(), ["attestations", "contents", "id-token"]);
  for (const name of ["ci", "benchmark", "release", "scorecard", "codeql", "deploy-site"]) {
    const text = readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8");
    for (const [, action] of text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      if (action!.startsWith("./")) continue;
      assert.match(action!, /@[0-9a-f]{40}$/, `${name}: ${action} is not pinned to a commit`);
    }
  }
});

test("Scorecard runs on the default branch and publishes its result, with no write access to the code", () => {
  const scorecard = workflow("scorecard");
  assert.deepEqual(Object.keys(scorecard.on).sort(), ["branch_protection_rule", "push", "schedule", "workflow_dispatch"]);
  const job = scorecard.jobs.analysis! as Job & { permissions: Record<string, string> };
  assert.equal(job.permissions.contents, "read");
  assert.equal(job.permissions["id-token"], "write");
  const run = job.steps!.find((step) => step.uses?.startsWith("ossf/scorecard-action@"))!;
  assert.equal(run.with!.publish_results, true);
});

test("nightly failures notify without executing code or artifacts from the failed run", () => {
  const alert = workflow("benchmark-alert");
  assert.ok("workflow_run" in alert.on);
  assert.match(alert.jobs.notify!.if!, /event == 'schedule'/);
  assert.match(alert.jobs.notify!.if!, /conclusion != 'success'/);
  assert.ok(alert.jobs.notify!.steps!.every((step) => !step.uses));
  assert.match(alert.jobs.notify!.steps![0]!.run!, /gh issue create/);
  assert.match(alert.jobs.notify!.steps![0]!.run!, /gh issue comment/);
});

test("CI, benchmark, and release workflows cache npm downloads", () => {
  for (const name of ["ci", "benchmark", "release"]) {
    for (const job of Object.values(workflow(name).jobs)) {
      for (const step of job.steps ?? []) {
        if (step.uses?.startsWith("actions/setup-node@") && step.with?.["registry-url"] === undefined) {
          assert.equal(step.with?.cache, "npm", name);
        }
      }
    }
  }
});
