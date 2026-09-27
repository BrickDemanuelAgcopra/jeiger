/**
 * How a surface draws CMS content and an ad slot — the rules `apps/web` and
 * `apps/mobile` both apply (P90b's `lib/cms-view.ts`, moved here by TASK-094h
 * before the phone wrote a second copy; P56's rule: a second copy could
 * _decide differently_ — which band layout a kind gets, which legal documents
 * a prompt asks about, which links are safe to follow, whether a slot draws
 * units or a note).
 *
 * Wording stays per surface: the web has a message catalogue, the phone its
 * own English. What a document _says_ is the API's; this file only decides
 * where it goes and whether a link may be followed.
 */

import type { AdServeResponse, AdUnit } from './ads.js';
import type { AdUpgradePrompt } from './ad-tracking.js';
import {
  LegalDocumentKindSchema,
  type CmsHomeSectionKind,
  type LegalDocumentKind,
  type MyLegalStatus,
} from './cms.js';

/** A page's own URL. `/p/:slug`, the path the iOS association already claims (q734). */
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

/** A route segment as a legal kind, or `null` (the screen then says "not found" without asking). */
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
 * A same-origin absolute path, and nothing else — the guard every surface
 * applies to a band's or a menu item's `href` before following it. Path-only
 * is the contract (`CmsPathSchema`), enforced here anyway: an off-site link on
 * the home page of a directory is an open redirect with a banner attached.
 */
export function isSafeCmsPath(href: string | null): href is string {
  if (href === null) return false;
  if (!href.startsWith('/')) return false;
  if (href.startsWith('//')) return false;
  return !href.includes('\\');
}

/**
 * Where a dismissal is remembered: the announcement's `key` **and** `version`,
 * so an edited announcement shows again (`CmsAnnouncementViewSchema`). Dots and
 * word characters only, so it is also a valid keychain key on the phone.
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

/**
 * What an ad slot draws (TASK-094a's `AdSlot`, TASK-094h's phone twin; P79,
 * q841, q819).
 *
 * - **`ad-free`** — the viewer's plan hides advertising: one quiet line where
 *   the slot would be, rather than a gap nobody can explain. Decided first, so
 *   a response that somehow carried units beside `adFree` still draws none.
 * - **`nothing`** — no units: nothing is drawn at all, and an ads outage reads
 *   as this too (every surface turns a failed serve into the empty slot).
 * - **`units`** — each labelled Sponsored, with the "Remove ads" prompt beside
 *   them when the serve minted one.
 */
export type AdSlotOutcome =
  | { readonly kind: 'ad-free' }
  | { readonly kind: 'nothing' }
  | {
      readonly kind: 'units';
      readonly units: readonly AdUnit[];
      readonly upgradePrompt: AdUpgradePrompt | null;
    };

export function adSlotOutcome(slot: AdServeResponse): AdSlotOutcome {
  if (slot.adFree) return { kind: 'ad-free' };
  if (slot.units.length === 0) return { kind: 'nothing' };
  return { kind: 'units', units: slot.units, upgradePrompt: slot.upgradePrompt };
}

/** A slot with nothing in it: what every failure to serve reads as. */
export const EMPTY_AD_SLOT: AdServeResponse = Object.freeze({
  units: [],
  adFree: false,
  upgradePrompt: null,
});

/**
 * The image rung a slot tile draws: the first variant at least `minWidth`
 * wide (the ladder is ascending), or the widest there is.
 */
export function adUnitImage(
  unit: AdUnit,
  minWidth = 320,
): { readonly url: string; readonly width: number; readonly height: number } | undefined {
  const variants = unit.image?.variants ?? [];
  return variants.find((variant) => variant.width >= minWidth) ?? variants.at(-1);
}
