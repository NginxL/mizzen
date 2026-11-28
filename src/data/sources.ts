/**
 * The files a collection reads. `source` is one path, address, or collection name; written as a list it names several
 * files, and the loader keeps the first in `source` and all of them in `sources`.
 */
import type { CollectionConfig } from "../contracts/index.ts";

/** Every source of a collection in list order: the list when `source` was written as one, else the one source. */
export function sourcesOf(entry: Pick<CollectionConfig, "source" | "sources">): readonly string[] {
  return entry.sources ?? [entry.source];
}
