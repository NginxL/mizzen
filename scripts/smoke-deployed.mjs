import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { setTimeout as pause } from "node:timers/promises";

// Use the browser version installed by the pinned theme checkout.
const requireFromLateen = createRequire(new URL("../../lateen/package.json", import.meta.url));
const { chromium } = requireFromLateen("playwright");
const [baseUrl, commit, reportPath] = process.argv.slice(2);
const base = new URL(baseUrl);
assert.ok(base.pathname.endsWith("/"), "the deployment URL must end in /");
assert.match(commit, /^[0-9a-f]{40}$/);

const route = (path) => new URL(path, base).href;
const sameOrigin = (url) => new URL(url, base).origin === base.origin;
const deadline = Date.now() + 180_000;
let deployed = "";
while (Date.now() < deadline) {
  deployed = await fetch(route("deploy-commit.txt"), { signal: AbortSignal.timeout(5_000) })
    .then((response) => response.ok ? response.text() : "")
    .catch(() => "");
  if (deployed.trim() === commit) break;
  await pause(2_000);
}
assert.equal(deployed.trim(), commit, "GitHub Pages did not serve the expected commit");

const visits = [
  { path: "", heading: "Mizzen, a deterministic docs engine", check: checkHome },
  { path: "install/", heading: "Install and quickstart", check: checkCopy },
  { path: "presets/", heading: "Presets and Theme Studio" },
  { path: "data/collections/", heading: "Collections" },
  { path: "this-page-does-not-exist/", status: 404 },
];

async function checkHome(page) {
  const search = page.locator("dialog[data-search]");
  await page.locator("[data-search-open]").click();
  await search.locator("[data-search-input]").fill("install");
  await search.locator(`[data-search-results] a[href="${base.pathname}install/"]`).first().waitFor();
  await page.keyboard.press("Escape");

  const toggle = page.locator("[data-theme-toggle] .theme-toggle-button");
  const drawer = !(await toggle.isVisible());
  const theme = () => page.locator("html").getAttribute("data-theme");
  const before = await theme();
  for (let press = 0; press < 3 && await theme() === before; press++) {
    if (drawer) await page.locator("[data-drawer-open]").click();
    await (drawer ? page.locator("[data-drawer-theme]") : toggle).click();
    if (drawer) await page.keyboard.press("Escape");
  }
  const after = await theme();
  assert.notEqual(after, before, "the theme toggle did not change the theme");
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await theme(), after, "the theme choice did not persist");

  await page.locator(`main a[href="${base.pathname}install/"]:visible`).first().click();
  await page.waitForURL(route("install/"), { waitUntil: "networkidle" });
}

async function checkCopy(page) {
  await page.locator(".code-copy:visible").first().click();
  await page.locator(".code-copy-status").filter({ hasText: /^Copied$/ }).waitFor({ state: "attached" });
}

const cases = [];
const browser = await chromium.launch();
try {
  for (const { path, heading, check, status = 200 } of visits) {
    for (const width of [1280, 390]) {
      for (const colorScheme of ["light", "dark"]) {
        const context = await browser.newContext({
          viewport: { width, height: 800 },
          colorScheme,
          permissions: ["clipboard-read", "clipboard-write"],
        });
        const errors = new Set();
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        page.on("pageerror", (error) => errors.add(error.message));
        page.on("console", (message) => {
          if (message.type() !== "error" || !sameOrigin(message.location().url)) return;
          if (status === 404 && /Failed to load resource.*\b404\b/.test(message.text())) return;
          errors.add(message.text());
        });
        page.on("request", (request) => {
          const url = new URL(request.url());
          if (sameOrigin(url) && !url.pathname.startsWith(base.pathname)) errors.add(`Outside site base: ${url}`);
        });
        page.on("requestfailed", (request) => {
          const failure = request.failure()?.errorText;
          if (sameOrigin(request.url()) && failure !== "net::ERR_ABORTED") {
            errors.add(`${failure}: ${request.url()}`);
          }
        });
        page.on("response", (response) => {
          if (!sameOrigin(response.url()) || response.status() < 400) return;
          if (status === 404 && response.status() === 404 && response.url() === route(path)
              && response.request().isNavigationRequest()) return;
          errors.add(`HTTP ${response.status()} ${response.url()}`);
        });

        let actualStatus;
        try {
          const response = await page.goto(route(path), { waitUntil: "networkidle" });
          actualStatus = response?.status();
          assert.equal(actualStatus, status, `unexpected HTTP status at ${route(path)}`);
          if (heading) await page.getByRole("heading", { name: heading, level: 1, exact: true }).waitFor();
          else await page.locator(".state-not-found h1").waitFor();
          await check?.(page);
        } catch (error) {
          errors.add(error.message);
        } finally {
          await context.close();
        }
        cases.push({ path: `/${path}`, width, colorScheme, expectedStatus: status, status: actualStatus ?? null, errors: [...errors] });
      }
    }
  }
} finally {
  await browser.close();
}

await writeFile(reportPath, JSON.stringify({ base: base.href, commit, cases }, null, 2) + "\n");
const failures = cases.filter(({ errors }) => errors.length > 0);
for (const { path, width, colorScheme, errors } of failures) {
  console.error(`${path} (${width}px, ${colorScheme}): ${errors.join("\n")}`);
}
assert.equal(failures.length, 0, `${failures.length} of ${cases.length} deployed visits failed`);
console.log(`OK: ${cases.length} deployed visits at ${base.href} on ${commit}`);
