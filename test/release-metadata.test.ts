import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { version } from "../src/index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

const read = (path: string): Promise<string> => readFile(join(root, path), "utf8");

test("the package, lockfile, changelog, navigation, and site show one release version", async () => {
  const manifest = JSON.parse(await read("package.json")) as { version: string };
  const lock = JSON.parse(await read("package-lock.json")) as {
    version: string;
    packages: Record<string, { version?: string }>;
  };
  assert.equal(version, manifest.version);
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[""]?.version, manifest.version);

  const changelog = await read("CHANGELOG.md");
  const prefix = `## ${manifest.version} — `;
  const release = changelog.split("\n").find((line) => line.startsWith(prefix));
  assert.match(release?.slice(prefix.length) ?? "", /^\d{4}-\d{2}-\d{2}$/);
  const unreleased = changelog.split("## Unreleased")[1]?.split("\n## ")[0]?.trim();
  assert.equal(unreleased, "", "move changelog fragments into the release section");

  const upgrade = await read("site/upgrade.md");
  assert.ok(upgrade.split("\n").includes(`title: Upgrade to ${manifest.version}`));
  assert.ok(upgrade.includes(`@velella/mizzen@${manifest.version}`));
  assert.ok((await read("site/_data/navigation.yml")).includes(`Upgrade to ${manifest.version}`));
});
