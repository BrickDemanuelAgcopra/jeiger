/**
 * A sponsored click's unit id, remembered per listing for the app's session
 * (q987 · `ADS-3`; ADR-144 §5) — the web's `AdHandoff`, on the phone.
 *
 * An organization's sponsored press opens the listing (or its product) with
 * `jeiger_unit=<id>`. The screen remembers it for that listing, because the
 * visitor may reach the Website button through other screens, and the Website
 * button hands it to the brand's own site (`websiteWithAdUnit`), which reports
 * it to the Conversion API. In memory only: it names a unit, not the viewer,
 * and a cold start is a new visit.
 */

import {
  AD_UNIT_PARAM,
  adUnitParamOf,
  handoffUnitOf,
  websiteWithAdUnit,
  type MasonryCard,
} from '@jeiger/contracts';

const remembered = new Map<string, string>();

/** Remember a route parameter's unit id for this listing, when it is one. */
export function rememberAdHandoff(businessId: string, param: unknown): void {
  const unit = adUnitParamOf(param);
  if (unit !== undefined) remembered.set(businessId, unit);
}

/** The unit id this listing's visit came from, if any (TASK-101p's counter code). */
export function adHandoffOf(businessId: string): string | undefined {
  return remembered.get(businessId);
}

/** The listing's website, carrying the unit id its visit came from, if any. */
export function websiteFor(businessId: string, website: string): string {
  return websiteWithAdUnit(website, remembered.get(businessId));
}

/**
 * A masonry card's Visit target (TASK-101p, q987): the product's site, carrying
 * an organization's unit id the way the listing's Website does; `null` when the
 * card has no site.
 */
export function visitUrlFor(card: Pick<MasonryCard, 'visitUrl' | 'ad'>): string | null {
  return card.visitUrl == null ? null : websiteWithAdUnit(card.visitUrl, handoffUnitOf(card.ad));
}

/** Tests only: forget every listing. */
export function forgetAdHandoffs(): void {
  remembered.clear();
}

/** Route parameters carrying a unit id, or none — spread into a push's `params`. */
export function unitParams(
  unit: string | undefined,
): Partial<Record<typeof AD_UNIT_PARAM, string>> {
  return unit === undefined ? {} : { [AD_UNIT_PARAM]: unit };
}
