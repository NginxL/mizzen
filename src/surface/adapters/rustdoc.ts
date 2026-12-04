import { readRustdoc } from "../../api-reference/rustdoc.ts";
import type { RustdocLock, SurfaceAdapterResult, SurfaceItem } from "../../contracts/surface.ts";
import { sortItems } from "../contract.ts";

export async function discoverRustdoc(root: string, file: string): Promise<SurfaceAdapterResult & { lock?: RustdocLock }> {
  const { snapshot, diagnostics } = await readRustdoc(root, file);
  const items: SurfaceItem[] = (snapshot?.items ?? []).map((item) => ({
    id: item.id, area: "api", kind: "symbol", name: item.name, source: item.source,
    signature: `${item.kind} ${item.name}`, stability: item.deprecated ? "deprecated" : "stable",
  }));
  return {
    version: 1, area: "api", items: sortItems(items),
    findings: diagnostics.map(({ id, severity, message, pos }) => ({ code: id, severity, message, ...(pos === undefined ? {} : { pos }) })),
    ...(snapshot === undefined ? {} : { lock: snapshot.lock }),
  };
}
