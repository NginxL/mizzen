/**
 * Runs the migration examples in `docs/upgrade-0.2.9.md` through the public CLI and contracts, so the guide's claims
 * about compatibility are observed rather than asserted: an unconfigured 0.2.8 site still writes the same bytes, a
 * `public` value is the absent default, a draft leaves a public build, an offline export repeats byte for byte, and the
 * gateway, workflow-pack, and durable-state versions are the documented ones.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  GATEWAY_SESSION_VERSION,
  SANDBOX_PROFILE_VERSION,
  THEME_CONTRACT_MAJOR,
  THEME_CONTRACT_MINOR,
} from "../src/contracts/index.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BIN = join(ROOT, "bin/mizzen.ts");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const guide = read("docs/upgrade-0.2.9.md");
const schema = (name: string): { properties?: { version?: { const?: unknown } } } =>
  JSON.parse(read(`schema/${name}`)) as { properties?: { version?: { const?: unknown } } };

function tree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function theme(root: string): string {
  const dir = join(root, "theme");
  tree(dir, {
    "src/index.ts": 'export const theme = { name: "guide", folders: ["layouts"] };\n',
    "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
  });
  return dir;
}

function run(args: readonly string[], cwd = ROOT): string {
  return execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
}

function hashes(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else found[relative(root, path).split("\\").join("/")] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(root);
  return found;
}

test("the guide covers every changed area and gives each one an example", () => {
  for (const topic of [
    "GATEWAY_SESSION_VERSION", "classifications", "arguments", "durable-task-state.schema.json", "workflow-pack.schema.json",
    "ask provider", "searchIndex", "editorial.lock.json", "visibility", "--audience", "mizzen export",
  ]) {
    assert.ok(guide.includes(topic), `the guide does not mention ${topic}`);
  }
  assert.ok((guide.match(/^```/gm) ?? []).length >= 14, "each area carries an example");
});

test("a 0.2.8 site and the same site with visibility: public write the same content", () => {
  const parent = mkdtempSync(join(tmpdir(), "upgrade-0.2.9-"));
  try {
    const plain = join(parent, "plain");
    const visible = join(parent, "visible");
    const files = {
      "mizzen.yml": "title: Guide\nurl: https://example.test\n",
      "index.md": "---\ntitle: Home\n---\n\n# Home\n\nHello.\n",
      "guide/install.md": "---\ntitle: Install\n---\n\n# Install\n\nRun it.\n",
    };
    tree(plain, files);
    tree(visible, { ...files, "mizzen.yml": "title: Guide\nurl: https://example.test\nvisibility: public\n" });
    const themeRoot = theme(parent);
    run(["build", plain, "--out", join(parent, "out-plain"), "--theme", themeRoot]);
    run(["build", visible, "--out", join(parent, "out-visible"), "--theme", themeRoot]);
    // The source copy, access manifest, and cache headers record the configured value; every content file is byte-identical.
    const publicFiles = (root: string): Record<string, string> =>
      Object.fromEntries(
        Object.entries(hashes(root)).filter(
          ([path]) => !path.startsWith(".mizzen/") && !["mizzen.yml", "_headers"].includes(path),
        ),
      );
    assert.deepEqual(publicFiles(join(parent, "out-visible")), publicFiles(join(parent, "out-plain")));
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("a private page leaves the public bundle and returns for its audience", () => {
  const parent = mkdtempSync(join(tmpdir(), "upgrade-visibility-"));
  try {
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": "title: Guide\nurl: https://example.test\n",
      "index.md": "---\ntitle: Home\n---\n\n# Home\n\nHello.\n",
      "staff/plan.md": "---\ntitle: Plan\nvisibility: [staff]\n---\n\n# Plan\n\nstaff-canary.\n",
    });
    const themeRoot = theme(parent);
    run(["build", site, "--out", join(parent, "out-public"), "--theme", themeRoot]);
    assert.equal(existsSync(join(parent, "out-public/staff/plan/index.html")), false);
    run(["build", site, "--out", join(parent, "out-staff"), "--theme", themeRoot, "--audience", "staff"]);
    assert.match(readFileSync(join(parent, "out-staff/staff/plan/index.html"), "utf8"), /staff-canary/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("an editorial draft is withheld from a public build and reported in the queue", () => {
  const parent = mkdtempSync(join(tmpdir(), "upgrade-editorial-"));
  try {
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": "title: Guide\nurl: https://example.test\n",
      "index.md": "---\ntitle: Home\n---\n\n# Home\n\nHello.\n",
      "guide/draft.md": "---\ntitle: Draft\n---\n\n# Draft\n\ndraft-canary.\n",
      "editorial.lock.json": '{ "version": 1, "pages": [{ "page": "guide/draft.md", "state": "draft" }] }\n',
    });
    run(["build", site, "--out", join(parent, "out"), "--theme", theme(parent), "--as-of", "2026-12-01"]);
    assert.equal(existsSync(join(parent, "out/guide/draft/index.html")), false);
    const queue = JSON.parse(readFileSync(join(parent, "out/editorial-queue.json"), "utf8")) as {
      counts: { withheld: number };
    };
    assert.equal(queue.counts.withheld, 1);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("an offline export repeats byte for byte and carries the PDF and local search index", () => {
  const parent = mkdtempSync(join(tmpdir(), "upgrade-export-"));
  try {
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": "title: Guide\nurl: https://example.test\n",
      "index.md": "---\ntitle: Home\n---\n\n# Home\n\nHello.\n",
      "guide/install.md": "---\ntitle: Install\n---\n\n# Install\n\nRun it.\n",
    });
    const themeRoot = theme(parent);
    run(["export", site, "--out", join(parent, "one"), "--theme", themeRoot, "--as-of", "2026-12-01"]);
    run(["export", site, "--out", join(parent, "two"), "--theme", themeRoot, "--as-of", "2026-12-01"]);
    assert.deepEqual(hashes(join(parent, "two")), hashes(join(parent, "one")));
    assert.equal(readFileSync(join(parent, "one/book.pdf")).subarray(0, 5).toString(), "%PDF-");
    assert.ok(existsSync(join(parent, "one/search-index.json")));
    assert.ok(existsSync(join(parent, "one/offline-export-receipt.json")));
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("the gateway, sandbox, durable-state, and workflow-pack versions are the documented ones", () => {
  assert.equal(GATEWAY_SESSION_VERSION, 1);
  assert.equal(SANDBOX_PROFILE_VERSION, 1);
  assert.equal(THEME_CONTRACT_MAJOR, 1);
  assert.ok(THEME_CONTRACT_MINOR >= 8);
  assert.equal(schema("durable-task-state.schema.json").properties?.version?.const, 1);
  assert.equal(schema("workflow-pack.schema.json").properties?.version?.const, 1);
  const capabilities = JSON.parse(run(["agent", "capabilities"])) as { version: number };
  assert.equal(capabilities.version, 1);
  assert.match(run(["mcp", join(ROOT, "fixtures/compat-0.2.4/site"), "--print-config", "claude-code"]), /"mcpServers"/);
});

test("the documented workflow verification accepts a consumer pack and lists the shipped ones", () => {
  const parent = mkdtempSync(join(tmpdir(), "upgrade-pack-"));
  try {
    cpSync(join(ROOT, "test/fixtures/workflow-packs/custom"), join(parent, "pack"), { recursive: true });
    assert.match(run(["workflow", "verify", join(parent, "pack/manifest.json"), "--lock", join(parent, "pack/manifest.lock.json")]), /acme\/onboarding@0\.1\.0: ok/);
    const list = JSON.parse(run(["workflow", "list", "--json"])) as { packs: { manifest: { id: string } }[] };
    assert.ok(list.packs.some((pack) => pack.manifest.id === "api-change"), "the api-change pack is not listed");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
