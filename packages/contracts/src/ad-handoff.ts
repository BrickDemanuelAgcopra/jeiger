/**
 * Handing a served unit's id to the advertiser, and what a sponsored card
 * draws of an enterprise unit (q987, q996 · `ADS-3`; ADR-144 §5, ADR-145 §3).
 *
 * The Conversion API (`POST /ads/conversions`) credits a conversion to a
 * **clicked** unit by its id, and a unit's destination is always a page on
 * JEIGER (q503), so the id has to travel: the sponsored link carries it to the
 * listing as `?jeiger_unit=<id>`, and the listing's **Website** link hands it
 * on to the brand's own site under the same name, where the brand reads it and
 * reports it back. Only an organization's unit carries it, because only an
 * organization's clicks leave a memo the Conversion API can match (q982); a
 * business's or an organizer's unit would hand a bearer token to a site that
 * could do nothing with it.
 *
 * Everything here is pure, so the web and the phone cannot build the two
 * links differently.
 */

import {
  AdImpressionIdSchema,
  type AdCardCreative,
  type AdCoBrandLogo,
  type AdTracking,
} from './ad-tracking.js';
import type { AdUnit } from './ads.js';

/** The query parameter the unit id travels in — in-app and on the brand's own site. */
export const AD_UNIT_PARAM = 'jeiger_unit';

/**
 * The id a served unit hands on, or `undefined` when it hands on none.
 *
 * A unit from `GET /ads/serve` says who paid (`owner`); a search or masonry
 * card's `ad` says it through `creative`, which the API puts on an
 * organization's unit only (`cardTrackingOf`).
 */
export function handoffUnitOf(
  ad: Pick<AdUnit, 'impressionId' | 'owner'> | AdTracking | undefined,
): string | undefined {
  if (ad === undefined) return undefined;
  const organization = 'owner' in ad ? ad.owner.type === 'organization' : ad.creative !== undefined;
  return organization ? ad.impressionId : undefined;
}

/** A query parameter's value as a unit id, or `undefined` for anything else. */
export function adUnitParamOf(param: unknown): string | undefined {
  const text = Array.isArray(param) ? undefined : param;
  return AdImpressionIdSchema.safeParse(text).success ? (text as string) : undefined;
}

/**
 * An in-app `path` with `?jeiger_unit=<id>`, keeping its query and putting the
 * parameter before a `#fragment`; `path` unchanged when there is no id.
 */
export function withAdUnit(path: string, unitId: string | undefined): string {
  if (unitId === undefined) return path;
  const hashAt = path.indexOf('#');
  const base = hashAt === -1 ? path : path.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : path.slice(hashAt);
  const pattern = new RegExp(`([?&])${AD_UNIT_PARAM}=[^&]*`, 'u');
  const next = pattern.test(base)
    ? base.replace(pattern, `$1${AD_UNIT_PARAM}=${unitId}`)
    : `${base}${base.includes('?') ? '&' : '?'}${AD_UNIT_PARAM}=${unitId}`;
  return `${next}${hash}`;
}

/**
 * A listing's own website with the unit id added, or the website unchanged
 * when there is no id or it is not an `http(s)` URL that can carry one.
 */
export function websiteWithAdUnit(website: string, unitId: string | undefined): string {
  // String work rather than `URL#searchParams`, which the phone's runtime does
  // not implement; the id is base64url, so it needs no escaping.
  if (unitId === undefined || !/^https?:\/\/[^/?#\s]+/iu.test(website)) return website;
  return withAdUnit(website, unitId);
}

/** A tracking number as the `tel:` link a card's call button opens. */
export function trackingPhoneHref(trackingPhone: string): string {
  return `tel:${trackingPhone}`;
}

/** What a card draws of an enterprise unit's creative (q996): its words and its partner. */
export interface AdCardPromotion {
  readonly headline: string;
  readonly body: string | null;
  /** The co-brand partner's name, or `null` for a creative with none. */
  readonly partner: string | null;
  /** The partner's logo (q998), or `null` — none, or no partner. */
  readonly partnerLogo: AdCoBrandLogo | null;
}

/** A card's creative as drawn, or `undefined` for a card that has none. */
export function adCardPromotionOf(
  creative: AdCardCreative | undefined,
): AdCardPromotion | undefined {
  if (creative === undefined) return undefined;
  return {
    headline: creative.headline,
    body: creative.body,
    partner: creative.coBrand?.name ?? null,
    partnerLogo: creative.coBrand?.logo ?? null,
  };
}
