import { readFile, writeFile } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import type { HostingConfigProvider } from "../contracts/hosting-config.ts";
import { previewHostingConfig } from "../import/hosting-config.ts";

function inferProvider(file: string, explicit: string | undefined): HostingConfigProvider {
  if (explicit === "netlify" || explicit === "vercel") return explicit;
  if (explicit !== undefined) throw new Error("--from needs netlify or vercel");
  const name = basename(file).toLowerCase();
  if (name === "netlify.toml") return "netlify";
  if (name === "vercel.json") return "vercel";
  throw new Error("cannot infer provider from filename; pass --from netlify or --from vercel");
}

export async function runHostingConfigImport(args: readonly string[], write: (text: string) => void): Promise<number> {
  let file: string | undefined;
  const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (!arg.startsWith("-") && file === undefined) {
      file = arg;
      continue;
    }
    if (!["--from", "--base", "--out"].includes(arg) || flags.has(arg)) throw new Error(`unexpected argument: ${arg}`);
    const value = args[++index];
    if (value === undefined || value.startsWith("-")) throw new Error(`${arg} needs a value`);
    flags.set(arg, value);
  }
  if (file === undefined) throw new Error("import hosting needs a source file");
  const from = inferProvider(file, flags.get("--from"));
  const base = flags.get("--base");
  const text = await readFile(file, "utf8");
  const label = isAbsolute(file) ? basename(file) : file.replaceAll("\\", "/").replace(/^\.\//, "");
  const result = previewHostingConfig({ from, file: label, text, ...(base === undefined ? {} : { base }) });
  write(`${JSON.stringify(result, null, 2)}\n`);
  const hasErrors = result.diagnostics.some((d) => d.severity === "error");
  if (hasErrors) return 1;
  const out = flags.get("--out");
  if (out !== undefined) await writeFile(out, result.output.contents, { flag: "wx" });
  return 0;
}
