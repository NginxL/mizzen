/**
 * An Astro content collections site read as data: the collections its config declares, every record the content folder
 * holds, the draft each record marks, and each reference between records. A record that violates its schema, and a
 * reference that names no record, is reported at its source line; a schema construct version 1 cannot read is named
 * with its line instead of being guessed.
 */
import type { Diagnostic } from "./diagnostic.ts";

/** One source file the reader parses: its path relative to the source root and its exact text. */
export interface AstroCollectionsFile {
  /** Path relative to the source root, using `/` on every platform. */
  readonly path: string;
  readonly text: string;
}

/** A field kind version 1 reads from a collection schema. */
export type AstroFieldType = "string" | "number" | "boolean" | "date" | "reference";

/** One field of a collection's schema, with the line that declares it. */
export interface AstroSchemaField {
  /** The field name, as the schema declares it. */
  readonly name: string;
  /** The type version 1 reads; absent when the construct is outside version 1. */
  readonly type?: AstroFieldType;
  /** True unless the field is declared `.optional()`, or its construct is unreadable. */
  readonly required: boolean;
  /** The collection a `reference` field points at. */
  readonly collection?: string;
  /** 1-based line of the field in the config file. */
  readonly line: number;
  /** Why the field is not checked, when its construct is outside version 1. */
  readonly reason?: string;
}

/** One collection the config declares. */
export interface AstroCollection {
  /** The collection name, as the config key writes it. */
  readonly name: string;
  /** `content` for Markdown entries, `data` for JSON and YAML entries; the entries the folder holds decide it. */
  readonly kind: "content" | "data";
  /** The folder under the content root, relative and without a trailing slash. */
  readonly folder: string;
  /** The schema's fields, in declaration order; empty when the collection declares none. */
  readonly fields: readonly AstroSchemaField[];
}

/** One reference a record declares: the field, the collection it names, and the entry id. */
export interface AstroReference {
  /** The field that writes the reference. */
  readonly field: string;
  /** The collection the schema's `reference(...)` names. */
  readonly collection: string;
  /** The entry id the field holds. */
  readonly id: string;
  /** 1-based line of the field in the record's file. */
  readonly line: number;
}

/** One record a collection holds: one Markdown entry, or one JSON or YAML file. */
export interface AstroRecord {
  /** The collection the record belongs to. */
  readonly collection: string;
  /** The entry id: its path under the collection folder without an extension. */
  readonly id: string;
  /** The entry file, relative to the source root. */
  readonly source: string;
  /** 1-based line the record starts on: 1 for a data entry, 2 for a Markdown entry's front matter. */
  readonly line: number;
  /** True when the entry writes `draft: true`; the import keeps the page and marks it unpublished. */
  readonly draft: boolean;
  /** The record's fields, as the source holds them. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Every reference the record declares, in schema field order. */
  readonly references: readonly AstroReference[];
}

/** The parsed site: the declared collections and every record they hold. */
export interface AstroCollectionsSite {
  readonly version: 1;
  readonly format: "mizzen-astro-collections";
  /** The folder the collections live in, relative to the source root: `src/content`. */
  readonly contentRoot: string;
  /** Every declared collection, in config order. */
  readonly collections: readonly AstroCollection[];
  /** Every record, collection by collection in config order, then in code-point order of its source path. */
  readonly records: readonly AstroRecord[];
}

/** What the reader found: the site, or the reasons it refused the source. */
export interface AstroCollectionsResult {
  readonly site?: AstroCollectionsSite;
  readonly diagnostics: readonly Diagnostic[];
}
