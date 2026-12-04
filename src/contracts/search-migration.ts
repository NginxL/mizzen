import type { VisibilityValue } from "./permissions.ts";

/** One document in the provider-neutral search index. */
export interface SearchDocument {
  /** Stable identity within an index, independent of its output URL. */
  readonly id: string;
  /** The document's output URL, including any site base path. */
  readonly url: string;
  /** The first stable block ID when available. */
  readonly block: string | null;
  /** The language tag for this document. */
  readonly lang: string;
  /** The documentation version when available. */
  readonly version: string | null;
  /** The document's resolved visibility rule. */
  readonly visibility: VisibilityValue;
  readonly title: string;
  readonly text: string;
  /** Filter values by facet name. */
  readonly facets: Readonly<Record<string, readonly string[]>>;
}

export interface SearchIndex<T extends SearchDocument = SearchDocument> {
  readonly version: 1;
  /** The audiences this snapshot serves; an empty list is the public default. */
  readonly audience: readonly string[];
  /** SHA-256 of `documents` as canonical JSON. */
  readonly digest: string;
  readonly documents: readonly T[];
}

export interface AlgoliaExportRecord {
  readonly objectID: string;
  readonly url: string;
  readonly title?: string;
  readonly content?: string | null;
  readonly lang?: string;
  readonly hierarchy?: Readonly<Record<string, string | null>>;
  readonly facets?: Readonly<Record<string, string | readonly string[]>>;
}

export interface AlgoliaExport {
  readonly version: 1;
  readonly index: string;
  readonly records: readonly AlgoliaExportRecord[];
}

export interface MigratedSearchDocument extends SearchDocument {
  /** Non-empty hierarchy levels in ascending order. */
  readonly hierarchy: readonly { readonly level: number; readonly title: string }[];
}

/** A complete provider-neutral search snapshot and its migration manifest. */
export interface AlgoliaMigration {
  readonly version: 1;
  readonly format: "mizzen-algolia-migration";
  readonly search: SearchIndex<MigratedSearchDocument>;
  readonly facets: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly manifest: {
    readonly index: string;
    readonly previous: string | null;
    /** IDs present in the previous snapshot and absent from this one. */
    readonly deleted: readonly string[];
    /** SHA-256 of canonical JSON of this artifact with this field omitted. */
    readonly digest: string;
  };
}
