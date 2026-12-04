import { readFile, writeFile } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import type { RedirectFormat } from "../contracts/redirect-formats.ts";
import { previewRedirectFormats } from "../import/redirect-formats.ts";

function format(value: string | undefined, flag: string): RedirectFormat {
  if (value === "netlify" || value === "vercel" || value === "cloudflare") return value;
  throw new Error(`${flag} needs netlify, vercel, or cloudflare`);
}

export async function runRedirectImport(args: readonly string[], write: (text: string) => void): Promise<number> {
  let file: string | undefined;
  const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (!arg.startsWith("-") && file === undefined) {
      file = arg;
      continue;
    }
    if (!["--from", "--to", "--base", "--origin", "--out"].includes(arg) || flags.has(arg)) throw new Error(`unexpected argument: ${arg}`);
    const value = args[++index];
    if (value === undefined || value.startsWith("-")) throw new Error(`${arg} needs a value`);
    flags.set(arg, value);
  }
  if (file === undefined) throw new Error("import redirects needs a source file");
  const from = format(flags.get("--from"), "--from");
  const to = format(flags.get("--to"), "--to");
  const base = flags.get("--base");
  const origin = flags.get("--origin");
  const text = await readFile(file, "utf8");
  const label = isAbsolute(file) ? basename(file) : file.replaceAll("\\", "/").replace(/^\.\//, "");
  const result = previewRedirectFormats({ from, to, file: label, text,
    ...(base === undefined ? {} : { base }), ...(origin === undefined ? {} : { origin }) });
  write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.diagnostics.length > 0) return 1;
  const out = flags.get("--out");
  if (out !== undefined) await writeFile(out, result.output.contents, { flag: "wx" });
  return 0;
}
