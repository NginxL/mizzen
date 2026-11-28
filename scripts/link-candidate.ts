// Replace Lateen's locked registry copy with the already-built checkout under test.
import { accessSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

const [source, theme] = process.argv.slice(2);
if (!source || !theme || process.argv.length !== 4) {
  throw new Error("Usage: link-candidate.ts <mizzen directory> <lateen directory>");
}

const mizzen = resolve(source);
const installed = join(theme, "node_modules", "@velella", "mizzen");
accessSync(join(mizzen, "dist", "index.js"));
rmSync(installed, { recursive: true });
symlinkSync(mizzen, installed, "junction");
