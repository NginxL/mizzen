// acc-029-private-docs-10: HTML, search, JSON, and source maps agree on visibility, and the default stays safe with no configured host identity.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { AccessManifest, HostIdentity } from "../../src/contracts/permissions.ts";
import { decideHostAccess } from "../../src/permissions/host.ts";
import { build } from "../../src/pipeline/build.ts";

/** Writes `files` under `root`, creating their folders. */
function tree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/** Every file under `dir`, relative with `/`, sorted by path. */
function filesOf(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = base === "" ? entry.name : `${base}/${entry.name}`;
    if (entry.isDirectory()) out.push(...filesOf(join(dir, entry.name), path));
    else out.push(path);
  }
  return out.sort();
}

function manifestOf(out: string): AccessManifest {
  return JSON.parse(readFileSync(join(out, ".mizzen/access.json"), "utf8")) as AccessManifest;
}

/**
 * A minimal host: the manifest decides, the output folder serves. A page id is a directory holding `index.html`; a
 * resource the manifest does not name is 404 before the filesystem is read.
 */
function harness(out: string, manifest: AccessManifest) {
  return createServer((request, response) => {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const id = pathname.endsWith("/") ? pathname : `${pathname}/`;
    const header = request.headers.authorization;
    const identity: HostIdentity | undefined = header === "Bearer internal"
      ? { authenticated: true, audiences: ["internal"] }
      : header === "Bearer finance"
        ? { authenticated: true, audiences: ["finance"] }
        : undefined;
    const decision = decideHostAccess(manifest, {
      ...(identity === undefined ? {} : { identity }),
      resource: { kind: "page", id },
    });
    for (const [name, value] of Object.entries(decision.headers)) response.setHeader(name, value);
    if (!decision.allowed) {
      response.statusCode = decision.status;
      response.end(decision.body);
      return;
    }
    let body: string;
    try {
      body = readFileSync(join(out, id.slice(1), "index.html"), "utf8");
    } catch {
      response.statusCode = 404;
      response.end('{"error":"not_found","status":404}\n');
      return;
    }
    response.statusCode = 200;
    response.end(body);
  });
}

/** Starts the harness on a free loopback port, runs `check`, and closes it. */
async function withHost(
  out: string,
  check: (base: string, manifest: AccessManifest) => Promise<void>,
): Promise<void> {
  const manifest = manifestOf(out);
  const server = harness(out, manifest);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  try {
    await check(`http://127.0.0.1:${port}`, manifest);
  } finally {
    await new Promise<void>((closed) => server.close(() => closed()));
  }
}

const INTERNAL_TITLE = "Internal handbook";
const INTERNAL = "internal-1940-canary";
const STAFF_TITLE = "Staff handbook";
const STAFF = "staff-1940-canary";
const PRIVATE_TITLE = "Board minutes";
const PRIVATE = "private-1940-canary";

test("representative variants agree across HTML, search, JSON, and source maps, and the default is safe", async () => {
  const parent = mkdtempSync(join(tmpdir(), "private-docs-10-"));
  try {
    const theme = join(parent, "theme");
    tree(theme, {
      "src/index.ts": 'export const theme = { name: "t", folders: ["layouts"] };\n',
      "layouts/doc.ts": "export default (p: any) => `<html><body>${p.page.html}</body></html>`;\n",
    });
    const site = join(parent, "site");
    tree(site, {
      "mizzen.yml": ["title: End to end", "url: https://example.test", ""].join("\n"),
      "_data/navigation.yml": [
        "main:",
        "  - title: Home",
        "    url: /",
        "  - title: Guide",
        "    url: /guide/",
        "  - title: Internal handbook",
        "    url: /internal/",
        "  - title: Staff handbook",
        "    url: /staff/",
        "  - title: Board minutes",
        "    url: /private/",
        "",
      ].join("\n"),
      "index.md": ["---", "title: Home", "layout: doc", "---", "", "Home", ""].join("\n"),
      "guide.md": ["---", "title: Guide", "layout: doc", "---", "", "Guide body", "", "[Handbook](../internal/)", ""].join("\n"),
      "internal.md": [
        "---",
        "title: Internal handbook",
        "layout: doc",
        "visibility: [internal]",
        "---",
        "",
        INTERNAL,
        "",
        ":::audience{name=\"internal\"}",
        "internal block",
        ":::",
        "",
      ].join("\n"),
      "staff.md": ["---", "title: Staff handbook", "layout: doc", "visibility: [staff]", "---", "", STAFF, ""].join("\n"),
      "private.md": ["---", "title: Board minutes", "layout: doc", "visibility: private", "---", "", PRIVATE, ""].join("\n"),
    });

    const publicOut = join(parent, "public");
    const internalOut = join(parent, "internal");
    await build({ root: site, out: publicOut, themeRoot: theme, defaultLayout: "doc" });
    await build({ root: site, out: internalOut, themeRoot: theme, defaultLayout: "doc", audience: ["internal"] });

    // The public default, with no host identity, serves public pages and hides every restricted one behind 404.
    await withHost(publicOut, async (base) => {
      const guide = await fetch(`${base}/guide/`);
      assert.equal(guide.status, 200);
      assert.match(await guide.text(), /Guide body/);
      const guideText = await (await fetch(`${base}/guide/`)).text();
      assert.equal(guideText.includes("/internal/"), false, "the public HTML redacts the address of a hidden page");
      for (const path of ["/internal/", "/staff/", "/private/"]) {
        const denied = await fetch(`${base}${path}`);
        assert.equal(denied.status, 404, `${path} is absent without an identity`);
        assert.equal(denied.headers.get("cache-control"), "private, no-store");
        assert.equal(denied.headers.get("vary"), "Authorization");
        assert.equal((await denied.text()).includes("handbook"), false);
      }
    });

    // The internal variant requires identity (401), refuses the wrong audience (403), and serves the internal page.
    await withHost(internalOut, async (base) => {
      const anonymous = await fetch(`${base}/internal/`);
      assert.equal(anonymous.status, 401);
      assert.equal((await anonymous.text()).includes(INTERNAL), false);
      const wrong = await fetch(`${base}/internal/`, { headers: { authorization: "Bearer finance" } });
      assert.equal(wrong.status, 403);
      const allowed = await fetch(`${base}/internal/`, { headers: { authorization: "Bearer internal" } });
      assert.equal(allowed.status, 200);
      assert.match(await allowed.text(), new RegExp(INTERNAL));
      assert.equal((await fetch(`${base}/private/`, { headers: { authorization: "Bearer internal" } })).status, 404);
      assert.equal((await fetch(`${base}/staff/`, { headers: { authorization: "Bearer internal" } })).status, 404);
    });

    // Every machine-facing file agrees with the HTML in each variant.
    const leaks = (out: string, forbidden: readonly string[]): string[] =>
      filesOf(out).filter((path) => {
        const contents = readFileSync(join(out, path), "utf8");
        return forbidden.some((value) => contents.includes(value));
      });
    assert.deepEqual(leaks(publicOut, [INTERNAL_TITLE, INTERNAL, STAFF_TITLE, STAFF, PRIVATE_TITLE, PRIVATE, "/internal/", "/staff/", "/private/"]), []);
    assert.deepEqual(leaks(internalOut, [STAFF_TITLE, STAFF, PRIVATE_TITLE, PRIVATE, "/staff/", "/private/"]), []);
    for (const artifact of ["guide/index.json", "sourcemap.json", "llms.txt", "llms-full.txt", "sitemap.xml", "related.json"]) {
      assert.ok(filesOf(internalOut).includes(artifact), `${artifact} exists`);
    }
    assert.ok(filesOf(internalOut).some((path) => path.startsWith("pagefind/")), "the search index exists");
    assert.match(readFileSync(join(internalOut, "internal/index.html"), "utf8"), /internal block/);
    assert.match(readFileSync(join(publicOut, "index.html"), "utf8"), /Home/);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
