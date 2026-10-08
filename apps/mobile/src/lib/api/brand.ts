/**
 * The storefront this build is on (TASK-107h · `MON-4`; feature map §39
 * "White-label / multi-brand deployments … theme"; ADR-011 §2) — the phone's
 * twin of the web's `lib/server/brand.ts`.
 *
 * `GET /brand` answers the brand the API resolved from this build's
 * `x-jeiger-brand` (`storefrontHeaders`, on every call) — or `null` for the
 * core — and its four theme settings. It is public and asked **without** a
 * session: what a storefront looks like is the same for everybody on it, and
 * the read must work on the sign-in screen.
 *
 * ## What reaches the screen
 *
 * The answer is parsed with the contracts wire schema, never cast, and then
 * judged by the rules the web applies (contracts' `brand-storefront.ts`): the
 * colours by `brandColorsDrawn`, the logo by `brandAssetSrc` against this
 * build's CDN. Any failure — no network, a `400 unknown_brand` for a brand that
 * is not open, a shape this version cannot read — draws the core, as the web
 * does: never a guess at a brand's look. The favicon has no place on a phone
 * (the home-screen icon is the build's, PRD §12 q1203).
 */

import {
  BrandPresentationSchema,
  CORE_STOREFRONT,
  brandAssetSrc,
  brandColorsDrawn,
  type BrandPresentation,
} from '@jeiger/contracts';

import { cdnBaseUrl } from '../env';
import { fetchJson } from './http';

/**
 * A storefront read must not hold the splash screen as long as a feed page
 * may take: past this the app opens in the core's look and the next return to
 * the foreground asks again.
 */
export const STOREFRONT_TIMEOUT_MS = 5_000;

/** What the app draws of a storefront. */
export interface StorefrontView {
  /** The brand's slug, or `null` on the core. */
  readonly brand: string | null;
  /** `site.name`: the home screen's title, the wordmark's name. */
  readonly name: string;
  /** The logo, only from the CDN's origin; otherwise `null` and the name is drawn. */
  readonly logoUrl: string | null;
  /** `site.brand_colors`, the pairs that may be painted (`ThemeProvider`'s `brandColors`). */
  readonly colors: Readonly<Record<string, string>>;
}

/** A parsed `GET /brand` answer as the app draws it. */
export function storefrontViewOf(presentation: BrandPresentation, cdnUrl: string): StorefrontView {
  return {
    brand: presentation.brand?.slug ?? null,
    name: presentation.siteName,
    logoUrl: brandAssetSrc(presentation.logoUrl, cdnUrl),
    colors: brandColorsDrawn(presentation.colors),
  };
}

/** The core's look, as the catalogue ships it — what any failure draws. */
export const CORE_STOREFRONT_VIEW: StorefrontView = Object.freeze({
  brand: null,
  name: CORE_STOREFRONT.siteName,
  logoUrl: null,
  colors: Object.freeze({}),
});

/** `GET /brand` for this build. Never throws: a failure is the core. */
export async function readStorefront(signal?: AbortSignal): Promise<StorefrontView> {
  try {
    const presentation = await fetchJson(
      { path: '/brand', timeoutMs: STOREFRONT_TIMEOUT_MS, signal },
      BrandPresentationSchema,
    );
    return storefrontViewOf(presentation, cdnBaseUrl());
  } catch {
    return CORE_STOREFRONT_VIEW;
  }
}

/** Whether two views draw the same — so a re-read that changed nothing re-renders nothing. */
export function sameStorefront(a: StorefrontView, b: StorefrontView): boolean {
  if (a.brand !== b.brand || a.name !== b.name || a.logoUrl !== b.logoUrl) return false;
  const left = Object.entries(a.colors);
  return (
    left.length === Object.keys(b.colors).length &&
    left.every(([token, colour]) => b.colors[token] === colour)
  );
}
