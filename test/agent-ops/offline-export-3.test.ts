// acc-029-offline-export-3: the PDF renders from the verified print HTML, repeats byte for byte, carries its
// metadata and outline, resolves internal links, keeps external destinations, and records its renderer in a receipt.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../../src/cli/index.ts";
import { buildModel } from "../../src/model/build.ts";
import { exportOffline } from "../../src/outputs/offline/export.ts";
import { offlinePage, offlineSite } from "./offline-export-fixture.ts";

const FIXTURE = fileURLToPath(new URL("../fixtures/offline-export/metadata", import.meta.url));
const sha = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");

test("#1960 the PDF is rendered from the verified HTML and its receipt repeats it", async () => {
  const { site } = await buildModel(FIXTURE);
  const first = await exportOffline(site, { root: FIXTURE, formats: ["pdf", "html"] });
  assert.deepEqual(first.problems, []);
  const print = first.files.find((file) => file.path === "print.html");
  const pdf = first.files.find((file) => file.path === "book.pdf");
  const receiptFile = first.files.find((file) => file.path === "offline-export-receipt.json");
  assert.ok(print !== undefined && pdf !== undefined && receiptFile !== undefined);

  const bytes = pdf.contents as Uint8Array;
  const text = Buffer.from(bytes).toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4\n"));
  assert.ok(text.endsWith("%%EOF\n"));
  assert.match(text, /\/Outlines/);
  assert.match(text, /\/Title \(Field Manual\)/);
  assert.match(text, /\/Title \(Install\)/);
  assert.match(text, /\/Title \(Requirements\)/);
  assert.match(text, /\/Lang \(en\)/);
  assert.match(text, /\/Producer \(mizzen-pdf\/1\)/);
  assert.match(text, /\/Dests << \/doc-1 \[/);
  assert.match(text, /\/URI \(https:\/\/example\.test\/spec\)/);
  assert.match(text, /\/D \(doc-2\)/, "the internal page link resolves to the second page");
  assert.ok(!/CreationDate|ModDate/.test(text), "no clock value enters the document");

  const receipt = JSON.parse(String(receiptFile.contents)) as {
    manifest: string;
    print: { path: string; sha256: string; bytes: number };
    pdf: { path: string; sha256: string; bytes: number; renderer: string; html: { path: string; sha256: string; bytes: number } };
  };
  assert.equal(receipt.manifest, first.manifest.snapshot);
  assert.equal(receipt.print.path, "print.html");
  assert.equal(receipt.print.sha256, sha(String(print.contents)));
  assert.equal(receipt.pdf.path, "book.pdf");
  assert.equal(receipt.pdf.sha256, sha(bytes));
  assert.equal(receipt.pdf.bytes, bytes.byteLength);
  assert.equal(receipt.pdf.renderer, "mizzen-pdf/1");
  assert.deepEqual(receipt.pdf.html, receipt.print, "the PDF names the exact verified HTML it came from");

  const second = await exportOffline(site, { root: FIXTURE, formats: ["pdf", "html"] });
  const secondPdf = second.files.find((file) => file.path === "book.pdf");
  assert.equal(sha(secondPdf?.contents as Uint8Array), sha(bytes), "a repeated export gives the same PDF bytes");
  assert.equal(
    String(second.files.find((file) => file.path === "offline-export-receipt.json")?.contents),
    String(receiptFile.contents),
  );
});

test("#1960 the export command writes both formats by default", async () => {
  const parent = mkdtempSync(join(tmpdir(), "offline-pdf-cli-"));
  try {
    const { site, theme } = offlineSite(parent, { "install.md": offlinePage("Install", "Run the installer.") });
    const out = join(parent, "out");
    const errors: string[] = [];
    assert.equal(
      await main(["export", site, "--theme", theme, "--out", out], { log: () => {}, error: (message) => errors.push(message) }),
      0,
    );
    assert.deepEqual(errors, []);
    for (const file of ["offline-export.json", "offline-export-receipt.json", "print.html", "book.pdf"]) {
      assert.ok(existsSync(join(out, file)), `the bundle holds ${file}`);
    }
    const receipt = JSON.parse(readFileSync(join(out, "offline-export-receipt.json"), "utf8")) as { pdf: { renderer: string } };
    assert.equal(receipt.pdf.renderer, "mizzen-pdf/1");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
