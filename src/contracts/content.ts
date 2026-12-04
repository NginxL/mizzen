import type { FenceExampleResult } from "./code.ts";
import type { Direction, SiteConfig } from "./config.ts";
import type { EditorialFrontMatter, PageEditorial, SiteEditorial } from "./editorial.ts";
import type { Collection, ListProps, PageRecord } from "./data.ts";
import type { NavTree } from "./nav.ts";
import type { SiteNetwork } from "./network.ts";
import type { VisibilityValue, SiteAccess } from "./permissions.ts";
import type { PreparedReport, ReportView } from "./report.ts";
import type { SourcePos } from "./source.ts";
import type { TranslationReviewInput, TranslationReviewSource } from "./translation.ts";

/** What a page is: Markdown or HTML content (`doc`), a page with its own program (`app`), or a file copied as is (`asset`). */
export type PageKind = "doc" | "app" | "asset";

/** The `status` front matter values the engine checks. */
export type PageStatus = "experimental" | "beta" | "deprecated" | "proposed" | "accepted" | "rejected" | "superseded";

/** Instructions for agents that edit a page. */
export interface AgentInstructions {
  /** `false` for a generated page that must be changed at its source. */
  readonly edit?: boolean;
  /** The file to edit instead of this page. */
  readonly source?: string;
  /** A short instruction for the agent. */
  readonly notes?: string;
}

/** A page's front matter. The keys the engine reads are typed; every other key is kept and passed to the layout. */
export interface FrontMatter {
  /** Page title. */
  readonly title?: string;
  /** Meta description, `llms.txt` entry, and search excerpt. */
  readonly description?: string;
  /** Name of the theme layout that renders the page. */
  readonly layout?: string;
  /** Output URL, a path starting with `/`. */
  readonly permalink?: string;
  /** Old paths that redirect to this page. */
  readonly redirect_from?: string | readonly string[];
  /** A path or URL this page redirects to. */
  readonly redirect_to?: string;
  /** Page language, a BCP 47 tag. */
  readonly lang?: string;
  /** Text direction. */
  readonly dir?: Direction;
  /** Sort order among siblings in navigation built from folders. */
  readonly order?: number;
  /** Lifecycle status, checked by the engine and shown by the theme. */
  readonly status?: PageStatus;
  /** Instructions for agents editing this page. */
  readonly agent?: AgentInstructions;
  /** `false` keeps the page out of the search index. */
  readonly search?: boolean;
  /** `false` keeps the page out of the build. */
  readonly published?: boolean;
  /**
   * Who may read the page: `public`, `private`, or a list of audiences a reader must all hold. Absent inherits the
   * collection, then the site, and finally means `public`. A block marked `:::private` or `:::audience{name="…"}`
   * narrows the page for that part of its body.
   */
  readonly visibility?: VisibilityValue;
  /** The page's social image. */
  readonly image?: string;
  /** Links translations of the same page. */
  readonly translation_key?: string;
  /** Binds a translation's review to an explicitly recorded source revision. */
  readonly translation_review?: TranslationReviewInput;
  /** An explicit statement of how certain this page is, and the scope that limits it. */
  readonly knowledge?: unknown;
  /** Product behaviors this page documents, with their public surface, tests, evidence, and versions. */
  readonly behavior?: unknown;
  /**
   * The page's table of contents. `false` turns it off for the page; an object overrides the site's heading level
   * range, `min`, `max`, or both. An invalid range is reported as `toc.range`. Resolved into `Page.toc`.
   */
  readonly toc?: false | { readonly min?: number; readonly max?: number };
  /**
   * The page's editorial schedule, expiry, destination, and preview request. The state, approvals, and review comments
   * stay in `editorial.lock.json`; a page cannot approve itself. Resolved into `Page.editorial`.
   */
  readonly editorial?: EditorialFrontMatter;
  /** Any other key, kept for the layout. */
  readonly [key: string]: unknown;
}

/** A heading in a page, for the table of contents and anchor links. */
export interface Heading {
  /** Level, 1 to 6. */
  readonly depth: 1 | 2 | 3 | 4 | 5 | 6;
  /** The `id` of the heading element, unique within the page. */
  readonly id: string;
  /** The heading's plain text. */
  readonly text: string;
  /** Where the heading starts in the source. */
  readonly pos: SourcePos;
  /**
   * `false` only when the heading is excluded from the table of contents with `{.no-toc}`; unset on every other
   * heading, so a page that uses no flag keeps its model and output unchanged. An excluded heading keeps its `id`.
   */
  readonly toc?: boolean;
}

/** One covered file that differs from a page's review lock. */
export interface PageStaleFile {
  /** Path relative to `stale.root`, with `/` separators. */
  readonly path: string;
  /** What happened to the file since the last review. */
  readonly change: "changed" | "removed" | "added";
}

/** A page whose covered files changed since it was last marked as reviewed. */
export interface PageStale {
  /** `YYYY-MM-DD` of the last review; absent when the page was never marked. */
  readonly reviewed?: string;
  /** The files that differ, sorted by path. */
  readonly files: readonly PageStaleFile[];
}

/**
 * One block of a page that a stable identifier names. The identifier is unique across the site and matches
 * `[a-z0-9][a-z0-9-]{0,63}`: a heading declares it as `{#id}` on the heading, and every other block declares it
 * as `<!-- {#id} -->` on the line before. A block without a declaration gets an automatic `b-<10 hex>` id from its
 * content and its page.
 */
export interface Block {
  /** The stable identifier. */
  readonly id: string;
  /** Where the block sits in the source. */
  readonly pos: SourcePos;
  /** The visibility this block declared, when it did; absent inherits the page. */
  readonly visibility?: VisibilityValue;
  /** A hash of the block's normalized source, so a recorded id can be matched after the page moves around. */
  readonly fingerprint?: string;
  /** True when the source declares the id, so matching never replaces it. */
  readonly declared?: boolean;
  /** The heading's rendered anchor, which an edit can change while the id stays. */
  readonly anchor?: string;
  /** Anchors this block had before a heading edit, so an old link still lands here. */
  readonly aliases?: readonly string[];
}

/**
 * A stored machine reference to one block. It names the page by its stable source path, never by URL, so a permalink
 * change leaves it readable, and it names the block by the id `blocks.lock.json` records, which survives a move.
 */
export interface BlockReference {
  /** The reference format version; any value but 1 is not a reference this engine reads. */
  readonly version: 1;
  /** The page identifier: the page's source path, which a URL change leaves alone. */
  readonly page: string;
  /** The block identifier the lock records. */
  readonly block: string;
  /** The engine version that wrote the reference, when the writer records it. Resolution ignores it. */
  readonly build?: string;
}

/** What resolving a stored reference found. */
export type ReferenceStatus = "resolved" | "removed" | "unknown";

/** One reference's answer: its status and, when resolved, where the block is now. */
export interface ReferenceResolution {
  readonly status: ReferenceStatus;
  readonly reference: BlockReference;
  /** The block's current URL; present when `status` is `resolved`. */
  readonly url?: string;
  /** The source path of the page that holds the block now; present when `status` is `resolved`. */
  readonly source?: string;
  /** True when the block now lives on another page than the reference names. */
  readonly moved?: boolean;
}

/** One page of the site model. */
export interface Page {
  /** Report view attached to a generated check report page. */
  readonly reportView?: ReportView;
  /** Output URL including `base`, such as `/evergreen/guide/install/`. */
  readonly url: string;
  /** Where the page's content starts in its source file. */
  readonly source: SourcePos;
  /** Front matter after `defaults` are applied. */
  readonly frontMatter: FrontMatter;
  /** Page title: from front matter, else the first `h1`, else the file name. */
  readonly title: string;
  /** Page language, a BCP 47 tag. */
  readonly lang: string;
  /** Text direction. */
  readonly dir: Direction;
  /** Headings in document order. Every heading is listed; a theme filters with `toc` and `Heading.toc`. */
  readonly headings: readonly Heading[];
  /**
   * The table of contents setting: `false` when the page turns it off, else the heading levels it lists. Mizzen
   * resolves this from the site and front matter. If absent on a caller-supplied page, use levels 2 and 3.
   */
  readonly toc?: false | { readonly min: 1 | 2 | 3 | 4 | 5 | 6; readonly max: 1 | 2 | 3 | 4 | 5 | 6 };
  /**
   * The page's blocks in document order, each with its site-wide identifier; unset when the site has no
   * `blocks.lock.json`, so a site that does not use block ids keeps its model and output unchanged.
   */
  readonly blocks?: readonly Block[];
  /** Recorded test results keyed by the HTML code element’s `data-example-id`. Unrecorded fences have no entry. */
  readonly examples?: Readonly<Record<string, FenceExampleResult>>;
  /** The page's interactive example, when its front matter declares one. */
  readonly example?: import("./render.ts").InteractiveExample;
  /** The rendered body, with `data-source` on every block. */
  readonly html: string;
  /** The Markdown body without front matter, as the page's Markdown twin is written. */
  readonly markdown: string;
  /** Source-fingerprint and explicit review metadata for a localized document. */
  readonly translationReview?: TranslationReviewSource;
  /** What kind of page this is. */
  readonly kind: PageKind;
  /** The page's resolved visibility rule, after its collection and the site filled an absent value. */
  readonly visibility?: VisibilityValue;
  /** The record this page was built from, when it is a record page. */
  readonly record?: PageRecord;
  /** The records, groups, and pagination of a list page; unset on every other page. */
  readonly list?: ListProps;
  /**
   * True when the page reads a date value, a derived value, or a date filter, so the as-of date is part of its render key.
   * A page that sets none keeps its bytes and its hash when the as-of date moves.
   */
  readonly dates?: boolean;
  /**
   * The covered files that changed since the page was last reviewed; unset on a page without `covers` and on one whose
   * files are current. Read from the review lock and the files as they are, never from git.
   */
  readonly stale?: PageStale;
  /**
   * URL of the page this copy repeats, when version routing wrote one source at two URLs; unset on the copy that owns the
   * canonical URL and on every page of a site without version settings.
   */
  readonly aliasOf?: string;
  /**
   * The page's explicit knowledge declaration, when it wrote one; absent keeps the page out of nothing and reads as
   * `missing`, which is not one of the five statuses. Its span points at the exact `knowledge` key.
   */
  readonly knowledge?: import("./knowledge.ts").KnowledgeDeclaration;
  /**
   * The product behaviors this page documents, when it wrote any. Each declaration carries its own exact span, the
   * public surface it describes, its tests and expected outcomes, its evidence, versions, status, and environment.
   */
  readonly behaviors?: readonly import("./behavior.ts").BehaviorDeclaration[];
  /**
   * The page's editorial state, resolved from `editorial.lock.json` and the site's policy. Absent on a page the
   * workflow does not track; a tracked page that did not publish is not in `Site.pages` at all.
   */
  readonly editorial?: PageEditorial;
}

/** A record the URL lock published that its collection no longer holds. */
export interface RemovedRecord {
  /** The collection's name. */
  readonly collection: string;
  /** The record's id. */
  readonly id: string;
  /** Every URL the record published: its last one and the earlier ones. */
  readonly urls: readonly string[];
  /** Where readers go instead, from `onRemoved`; absent for the removed notice. */
  readonly target?: string;
}

/** A record its collection's lifecycle retires, whose page is replaced by a redirect to the record that replaced it. */
export interface RetiredRecord {
  /** The collection's name. */
  readonly collection: string;
  /** The record's id. */
  readonly id: string;
  /** Every URL the retired page published, its last one first; each redirects to `target`. */
  readonly urls: readonly string[];
  /** The current URL of the record that replaces it. */
  readonly target: string;
}

/**
 * How a preview build treats search engines: every page is `noindex`, and its canonical points at the preview's URL
 * rather than the production site's. Front matter `canonical_url` still wins.
 */
export interface PreviewPolicy {
  /** The absolute URL a page's canonical starts with: this base followed by the page's own URL. */
  readonly canonicalBase: string;
  /** The commit this preview was built from, from `--commit` or `GITHUB_SHA`; absent when unknown. */
  readonly commit?: string;
}

/** The site model: everything a build knows, assembled once and read by rendering and outputs. */
export interface Site {
  /** Validated public check report and its build-time comparisons and series. */
  readonly checkReport?: PreparedReport;
  /** The site config. */
  readonly config: SiteConfig;
  /** Every page, sorted by URL. */
  readonly pages: readonly Page[];
  /** The navigation lists. */
  readonly nav: NavTree;
  /** Files from `_data/`, keyed by file name without extension. */
  readonly data: Readonly<Record<string, unknown>>;
  /** Data collections, keyed by name; empty when the config declares none. */
  readonly collections: Readonly<Record<string, Collection>>;
  /** Records the URL lock published that their collections no longer hold, in lock order. */
  readonly removed?: readonly RemovedRecord[];
  /** Records the lifecycle retires whose URLs redirect to their replacement, in model order. */
  readonly retired?: readonly RetiredRecord[];
  /** The shared network, from the locked file; unset for a site that has no `network` key. */
  readonly network?: SiteNetwork;
  /** The preview policy, from `--preview-canonical` and `--commit`; unset for a normal build. */
  readonly preview?: PreviewPolicy;
  /** The site's decision records, with `supersededBy` filled and the lifecycle applied; unset when the site has none. */
  readonly decisions?: import("./decisions.ts").DecisionRecord[];
  /** The audience this variant was restricted to, and its policy and cache boundary; unset when no visibility is declared. */
  readonly access?: SiteAccess;
  /** The editorial workflow's queue and withheld pages; unset when no page is under editorial review. */
  readonly editorial?: SiteEditorial;
}
