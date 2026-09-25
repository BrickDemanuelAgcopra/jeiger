/**
 * How this app draws CMS content (P90b · `CMS-1`; ADR-116) — the pure half.
 *
 * No `server-only` and no imports from `lib/server`, so a Client Component
 * (the announcement banner) and a unit test can both read it. What a document
 * *says* is the API's; this file only decides where it goes on a page.
 */

import {
  LegalDocumentKindSchema,
  type CmsHomeSectionKind,
  type LegalDocumentKind,
  type MyLegalStatus,
} from '@jeiger/contracts';

/** A page's own URL. `/p/:slug`, the path the iOS association already claims. */
export function cmsPagePath(slug: string): string {
  return `/p/${encodeURIComponent(slug)}`;
}

/** The current version of a legal document. */
export function legalPath(kind: LegalDocumentKind): string {
  return `/legal/${kind}`;
}

/** One published version — the text somebody accepted. */
export function legalVersionPath(kind: LegalDocumentKind, version: number): string {
  return `/legal/${kind}/versions/${String(version)}`;
}

/** A route segment as a legal kind, or `null` (the page then 404s without asking the API). */
export function legalKindOf(segment: string): LegalDocumentKind | null {
  const parsed = LegalDocumentKindSchema.safeParse(segment);
  return parsed.success ? parsed.data : null;
}

/** A route segment as a version number: a positive integer written plainly, or `null`. */
export function legalVersionOf(segment: string): number | null {
  if (!/^[1-9][0-9]{0,8}$/u.test(segment)) return null;
  return Number(segment);
}

/**
 * How a home-page band is drawn, by its §35 kind.
 *
 * The kind never makes a band fetch anything (q729) — it picks a layout for
 * the heading and the editor-written items the band already carries:
 *
 * - `hero` — the large opening band.
 * - `heading` — a title between two parts of the page, and nothing else.
 * - `banner` — one wide image with its heading laid over the edge.
 * - `quotes` — testimonials: each item's title is the quotation.
 * - `cards` — every "featured …", Hot & New, collections, city guides and
 *   stories: a row of cards, each an image, a title and a link.
 * - `section` — a plain band.
 */
export type CmsBandLayout = 'hero' | 'heading' | 'banner' | 'quotes' | 'cards' | 'section';

const BAND_LAYOUTS: Readonly<Record<CmsHomeSectionKind, CmsBandLayout>> = {
  hero: 'hero',
  heading: 'heading',
  section: 'section',
  featured_categories: 'cards',
  featured_businesses: 'cards',
  featured_products: 'cards',
  featured_events: 'cards',
  featured_groups: 'cards',
  featured_cities: 'cards',
  hot_new: 'cards',
  collections: 'cards',
  city_guides: 'cards',
  stories: 'cards',
  banner: 'banner',
  testimonials: 'quotes',
};

export function cmsBandLayout(kind: CmsHomeSectionKind): CmsBandLayout {
  return BAND_LAYOUTS[kind];
}

/**
 * A same-origin absolute path, and nothing else — `FeedSections`' guard for a
 * band's `href`, which is path-only by contract and enforced here anyway.
 */
export function isSafeCmsPath(href: string | null): href is string {
  if (href === null) return false;
  if (!href.startsWith('/')) return false;
  if (href.startsWith('//')) return false;
  return !href.includes('\\');
}

/**
 * Where a dismissal is remembered: the announcement's `key` **and** `version`,
 * so an edited announcement shows again (`CmsAnnouncementViewSchema`).
 */
export function announcementDismissKey(key: string, version: number): string {
  return `jeiger.cms.dismissed.${key}.v${String(version)}`;
}

/**
 * The legal documents this account is asked to accept now: `needsAcceptance`
 * and a current version to accept (a document never published has none).
 *
 * `needsAcceptance` informs and blocks nothing (PRD §12 q728), so this is the
 * list a prompt shows — never a gate.
 */
export function legalDocumentsToAccept(
  status: MyLegalStatus | null,
): { readonly kind: LegalDocumentKind; readonly version: number }[] {
  if (status === null) return [];
  return status.documents.flatMap((document) =>
    document.needsAcceptance && document.currentVersion !== null
      ? [{ kind: document.kind, version: document.currentVersion }]
      : [],
  );
}

/**
 * The consent prompt's hidden fields — here rather than in the action file,
 * because a `'use server'` module may export only async functions. One name
 * for the form and the reader, so they cannot disagree.
 */
export const LEGAL_ACCEPT_FIELDS = { kind: 'kind', version: 'version' } as const;

/**
 * React keys for a list whose entries carry no id (blocks, list items, band
 * items): each entry's own text, with an occurrence count so two identical
 * entries stay two. Stable across renders of the same body, which is all a
 * key needs to be — a body is only ever replaced whole.
 */
export function keyedByContent<T>(
  values: readonly T[],
  textOf: (value: T) => string,
): { readonly key: string; readonly value: T }[] {
  const seen = new Map<string, number>();
  return values.map((value) => {
    const text = textOf(value);
    const count = seen.get(text) ?? 0;
    seen.set(text, count + 1);
    return { key: `${text}#${String(count)}`, value };
  });
}
