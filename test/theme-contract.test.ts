/**
 * Guards the theme-facing contract surface: each contract file a theme imports has its own recorded hash of its
 * declaration (`.d.ts`) as `npm pack` builds it, with comments removed and whitespace collapsed. A doc comment or a
 * reformat does not change the hash; a field, a type, or an export does. `THEME_CONTRACT_UPDATE=1 npm test` rewrites
 * the hash files after an intended change.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const FIXTURES = join(ROOT, "test/fixtures/theme-contract");

/**
 * The contract files this test hashes. `render.ts` and `tool.ts` keep the hashes recorded by `test/tools/contract.test.ts`;
 * `theme.ts` is hashed here, with its own hash file, as soon as its epic adds the file.
 */
const FILES = ["config.ts", "content.ts", "data.ts", "nav.ts", "output.ts", "theme.ts"].filter(
  (file) => file !== "theme.ts" || existsSync(join(ROOT, "src/contracts/theme.ts")),
);

let dts: string;

before(() => {
  dts = mkdtempSync(join(tmpdir(), "theme-contract-"));
  const tsc = join(ROOT, "node_modules/typescript/bin/tsc");
  execFileSync(process.execPath, [tsc, "-p", join(ROOT, "tsconfig.build.json"), "--emitDeclarationOnly", "--removeComments", "--outDir", dts], {
    cwd: ROOT,
    stdio: "pipe",
  });
});

after(() => {
  rmSync(dts, { recursive: true, force: true });
});

/** The normalized declaration text: comments are already removed, whitespace runs collapse to one space. */
function normalize(declaration: string): string {
  return declaration.replace(/\r\n/g, "\n").replace(/\s+/g, " ").trim();
}

const hashOf = (text: string): string => createHash("sha256").update(normalize(text)).digest("hex");

for (const file of FILES) {
  test(`${file}: the declaration matches its recorded hash`, () => {
    const built = readFileSync(join(dts, "contracts", file.replace(/\.ts$/, ".d.ts")), "utf8");
    const actual = hashOf(built);
    const path = join(FIXTURES, `${file}.sha256`);
    if (process.env["THEME_CONTRACT_UPDATE"] === "1") writeFileSync(path, `${actual}\n`);
    assert.ok(existsSync(path), `${file} has no hash file: add test/fixtures/theme-contract/${file}.sha256 (run with THEME_CONTRACT_UPDATE=1)`);
    assert.equal(
      actual,
      readFileSync(path, "utf8").trim(),
      `src/contracts/${file} changed the theme-facing contract. Update test/fixtures/theme-contract/${file}.sha256 (THEME_CONTRACT_UPDATE=1), add a changelog fragment, and bump THEME_CONTRACT_MINOR for an additive change or THEME_CONTRACT_MAJOR for a breaking one (after one release of deprecation notice).`,
    );
  });
}

test("a doc comment or a reformat leaves the hash unchanged, and an added field changes it", () => {
  const scratch = mkdtempSync(join(tmpdir(), "theme-contract-src-"));
  try {
    const compile = (source: string): string => {
      const file = join(scratch, "nav.ts");
      writeFileSync(file, source);
      execFileSync(
        process.execPath,
        [join(ROOT, "node_modules/typescript/bin/tsc"), file, "--declaration", "--emitDeclarationOnly", "--removeComments", "--outDir", join(scratch, "out")],
        { cwd: scratch, stdio: "pipe" },
      );
      return readFileSync(join(scratch, "out", "nav.d.ts"), "utf8");
    };
    const plain = compile("export interface Link { readonly title: string }\n");
    const documented = compile("/** A link. */\nexport interface Link {\n  /** Its title. */\n  readonly title: string;\n}\n");
    const widened = compile("export interface Link { readonly title: string; readonly rel?: string }\n");
    assert.equal(hashOf(plain), hashOf(documented), "a doc comment is not part of the hash");
    assert.equal(hashOf(plain), hashOf(compile("export interface Link {\n\n  readonly title:   string\n}\n")), "whitespace is not part of the hash");
    assert.notEqual(hashOf(plain), hashOf(widened));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
