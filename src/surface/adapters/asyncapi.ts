import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { readAsyncApiReference } from "../../api-reference/asyncapi.ts";
import type { AsyncApiLock, SurfaceAdapterResult, SurfaceItem } from "../../contracts/surface.ts";
import { itemId, sortItems } from "../contract.ts";

/** Discovers operations, channels, messages, and servers from one pinned AsyncAPI document. */
export async function discoverAsyncApi(root: string, file: string, version?: string): Promise<SurfaceAdapterResult & { lock?: AsyncApiLock }> {
  let text: string;
  try {
    if (isAbsolute(file)) throw new Error("absolute path");
    const [site, path] = await Promise.all([realpath(root), realpath(resolve(root, file))]);
    const under = relative(site, path);
    if (under === ".." || under.startsWith(`..${sep}`) || isAbsolute(under)) throw new Error("outside site");
    text = await readFile(path, "utf8");
  } catch {
    return {
      version: 1,
      area: "api",
      items: [],
      findings: [{ code: "asyncapi.input", severity: "error", message: `Cannot read AsyncAPI document "${file}" inside the site.`, pos: { file, line: 1, column: 1, endLine: 1, endColumn: 1 } }],
    };
  }

  const { document, diagnostics } = readAsyncApiReference(text, file);
  const items: SurfaceItem[] = [];
  if (document !== undefined) {
    for (const op of document.operations) {
      items.push({
        id: itemId("operation", op.id),
        area: "api",
        kind: "operation",
        name: op.id,
        source: op.source,
        stability: op.deprecated ? "deprecated" : "stable",
        signature: `${op.action} ${op.address}`,
        ...(version === undefined ? {} : { version: { introduced: version } }),
      });
    }
    for (const channel of document.channels) {
      items.push({
        id: `symbol:asyncapi:channel:${channel.id}`,
        area: "api",
        kind: "symbol",
        name: channel.address,
        source: channel.source,
        stability: "stable",
        signature: `channel ${channel.address}`,
        ...(version === undefined ? {} : { version: { introduced: version } }),
      });
    }
    for (const message of document.messages) {
      items.push({
        id: `symbol:asyncapi:message:${message.id}`,
        area: "api",
        kind: "symbol",
        name: message.name,
        source: message.source,
        stability: "stable",
        signature: `message ${message.name}`,
        ...(version === undefined ? {} : { version: { introduced: version } }),
      });
    }
    for (const server of document.servers) {
      items.push({
        id: `symbol:asyncapi:server:${server.name}`,
        area: "api",
        kind: "symbol",
        name: server.name,
        source: server.source,
        stability: "stable",
        signature: `${server.protocol} ${server.url}`,
        ...(version === undefined ? {} : { version: { introduced: version } }),
      });
    }
  }

  return {
    version: 1,
    area: "api",
    items: sortItems(items),
    findings: diagnostics.map(({ id, severity, message, pos }) => ({ code: id, severity, message, ...(pos === undefined ? {} : { pos }) })),
    ...(document === undefined ? {} : { lock: { title: document.title, version: document.version, asyncapi: document.asyncapi } }),
  };
}
