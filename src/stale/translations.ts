import { fallbackChain, resolveGroupLanguage, translationId } from "../content/lang-fallback.ts";
import { discoverVersions } from "../content/versions.ts";
import type { Page, Site } from "../contracts/content.ts";
import type { TranslationReviewInput, TranslationReviewPage, TranslationReviewProblem, TranslationReviewRecord, TranslationReviewReport, TranslationReviewSource } from "../contracts/translation.ts";
import { TRANSLATION_REVIEW_VERSION } from "../contracts/version.ts";
import { isFallbackCopy } from "../data/seo.ts";
import { frontMatterKeySpan } from "../knowledge/span.ts";
import { hashContent } from "./hash.ts";

export const TRANSLATION_REVIEW_FILE = "translation-review.json";

/** Capture the author-owned source before includes, defaults, or plugins can change its bytes. */
export function translationReviewSource({ text, file, raw, supported }: {
  readonly text: string;
  readonly file: string;
  readonly raw: unknown;
  readonly supported: boolean;
}): TranslationReviewSource {
  const source = text.replace(/^\uFEFF/, "");
  const sha256 = supported ? hashContent(Buffer.from(source.replace(/\r\n/g, "\n"))) : undefined;
  if (raw === undefined) return sha256 === undefined ? {} : { sha256 };
  const pos = frontMatterKeySpan(source, file, "translation_review") ?? { file, line: 1, column: 1, endLine: 1, endColumn: 1 };
  const value = raw as Record<string, unknown> | null;
  const input: TranslationReviewInput | undefined = value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 2 &&
    typeof value.source_sha256 === "string" && /^[a-f0-9]{64}$/.test(value.source_sha256) &&
    (value.status === "pending" || value.status === "reviewed")
    ? { source_sha256: value.source_sha256, status: value.status }
    : undefined;
  return {
    ...(sha256 === undefined ? {} : { sha256 }),
    declaration: input === undefined ? { pos } : { pos, input },
  };
}

function pageRef(page: Page): TranslationReviewPage {
  const sha256 = page.translationReview?.sha256;
  return { url: page.url, lang: page.lang, pos: page.source, ...(sha256 === undefined ? {} : { sha256 }) };
}

function reviewOf(page: Page | undefined, source: Page | undefined): TranslationReviewRecord["review"] {
  if (page === undefined) return { state: "missing", reason: "no-page" };
  const declared = page.translationReview?.declaration?.input;
  if (page.translationReview?.declaration !== undefined && (declared === undefined || page === source)) {
    return { state: "invalid", reason: "invalid-declaration" };
  }
  const binding = declared === undefined ? {} : { declared };
  if (page.translationReview?.sha256 === undefined) return { state: "unknown", reason: "unsupported-page", ...binding };
  if (page === source) return { state: "source", reason: "source-page" };
  if (source === undefined) return { state: "unknown", reason: "no-source", ...binding };
  const sha256 = source.translationReview?.sha256;
  if (sha256 === undefined) return { state: "unknown", reason: "unsupported-source", ...binding };
  if (declared === undefined) return { state: "missing", reason: "no-review" };
  if (declared.source_sha256 !== sha256) return { state: "stale", reason: "source-changed", declared };
  if (declared.status === "pending") return { state: "unknown", reason: "pending", declared };
  return { state: "verified", reason: "source-matches", declared };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Uses only the audience-filtered model, with no Git, clock, or filesystem access. */
export function translationReviewOf(site: Site): TranslationReviewReport | undefined {
  const languages = [...new Set(site.config.languages.map(({ code }) => code))].sort(compare);
  if (languages.length === 0) return undefined;
  const pages = site.pages.filter((page) => page.kind === "doc" && page.aliasOf === undefined && !isFallbackCopy(site, page))
    .sort((a, b) => compare(a.url, b.url));
  if (pages.length === 0) return undefined;

  const root = [site.config.repository?.dir, site.config.source].filter((part) => part && part !== ".").join("/");
  const groups = new Map<string, { version: string | null; id: string; pages: Page[] }>();
  for (const { page, version } of discoverVersions(pages, { roots: [root] })) {
    const id = translationId(page, site.config);
    const key = JSON.stringify([version, id]);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { version, id, pages: [page] });
    else group.pages.push(page);
  }

  const records: TranslationReviewRecord[] = [];
  const problems: TranslationReviewProblem[] = [];
  const chain = fallbackChain(site.config, site.data);
  for (const { version, id, pages: group } of groups.values()) {
    group.sort((a, b) => compare(a.url, b.url));
    const primary = resolveGroupLanguage(group, site.config.lang, []);
    const source = primary?.fallback === false ? primary.page : undefined;

    for (const page of group) {
      const declaration = page.translationReview?.declaration;
      if (declaration !== undefined && (declaration.input === undefined || page === source)) {
        problems.push({ id: "translation-review.invalid", severity: "warning", pos: declaration.pos,
          message: "Only a translation may declare translation_review with a lowercase SHA-256 and status pending or reviewed." });
      }
      if (page.translationReview?.sha256 === undefined) {
        problems.push({ id: "translation-review.unsupported", severity: "warning", pos: page.source,
          message: "Translation review hashes are available only for authored Markdown without restricted blocks or generated list content." });
      }
    }

    for (const lang of languages) {
      const resolved = resolveGroupLanguage(group, lang, chain);
      const page = resolved?.page;
      const status = resolved === undefined ? "missing" : resolved.fallback ? "fallback" : page === source ? "source" : "translation";
      records.push({
        id, version, lang, status,
        ...(source === undefined ? {} : { source: pageRef(source) }),
        ...(page === undefined ? {} : { resolved: pageRef(page) }),
        review: reviewOf(page, source),
      });
    }
  }
  records.sort((a, b) => compare(a.version ?? "", b.version ?? "") || compare(a.id, b.id) || compare(a.lang, b.lang));
  problems.sort((a, b) => compare(a.pos.file, b.pos.file) || a.pos.line - b.pos.line || a.pos.column - b.pos.column || compare(a.id, b.id));
  return { format: TRANSLATION_REVIEW_VERSION, records, problems };
}
