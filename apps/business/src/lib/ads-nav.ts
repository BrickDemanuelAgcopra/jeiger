/**
 * The Ads section's own link row (P93a · `ADS-1`, `ADS-2`).
 *
 * Routes under one sidebar node, the Reservations arrangement (P81b): the
 * campaigns, a new one, the promotions a business buys outright, and who pays.
 *
 * ## Two permissions, one node
 *
 * The node is drawn on `permission.marketing.manage`, which is what the
 * campaign and promotion routes ask. **Billing** is the exception and says so:
 * `GET …/ads/invoices`, `POST …/invoices/:id/pay` and `PUT …/ads/advertiser`
 * ask `permission.billing.manage` (P79), while `GET …/ads/advertiser` (who
 * pays) asks `permission.marketing.manage`. So the Billing tab opens on
 * **either** (`anyOf`, P93c's `DeveloperTab` shape): a Billing Only member
 * reaches it from the Billing section's link, and a Marketing member sees who
 * pays and is told which permission paying needs rather than shown a button
 * that 403s (P54's rule for two consoles over one record).
 *
 * Until TASK-093d the tab named `permission.billing.manage` alone, so a
 * Marketing member could use the page but no tab linked to it — found by
 * `e2e/roles.spec.ts`, whose rule is that a page a role may open is a tab that
 * role is drawn.
 */

import type { PermissionKey } from '@jeiger/contracts';

export const ADS_SEGMENT = 'ads';

export interface AdsTab {
  /** The path under `ads/`. Empty is the campaign list, the section's landing page. */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
  /**
   * Opened by any of these — what that tab's API routes ask, at the business.
   * More than one only where the page draws a half per permission.
   */
  readonly anyOf: readonly PermissionKey[];
}

const MARKETING = 'permission.marketing.manage' satisfies PermissionKey;
const BILLING = 'permission.billing.manage' satisfies PermissionKey;

export const ADS_TABS: readonly AdsTab[] = [
  { segment: '', messageKey: 'ads.tabs.campaigns', anyOf: [MARKETING] },
  { segment: 'new', messageKey: 'ads.tabs.new', anyOf: [MARKETING] },
  { segment: 'promotions', messageKey: 'ads.tabs.promotions', anyOf: [MARKETING] },
  // P101l · creatives naming this listing as an organization's co-brand partner.
  { segment: 'co-branding', messageKey: 'ads.tabs.coBranding', anyOf: [MARKETING] },
  // P106q · email placements: every `…/ads/email/*` route asks marketing (ADR-166 §4).
  { segment: 'email', messageKey: 'ads.tabs.email', anyOf: [MARKETING] },
  // Billing's own routes first: a member holding neither is refused naming it.
  { segment: 'billing', messageKey: 'ads.tabs.billing', anyOf: [BILLING, MARKETING] },
];

export function adsTabPath(businessId: string, segment: string): string {
  const suffix = segment.length === 0 ? '' : `/${segment}`;
  return `/b/${encodeURIComponent(businessId)}/${ADS_SEGMENT}${suffix}`;
}

/** One campaign's own page. */
export function adsCampaignPath(businessId: string, campaignId: string): string {
  return `${adsTabPath(businessId, '')}/${encodeURIComponent(campaignId)}`;
}

/** The tabs a membership may open, in order. */
export function visibleAdsTabs(permissions: readonly string[]): readonly AdsTab[] {
  return ADS_TABS.filter((tab) => tab.anyOf.some((key) => permissions.includes(key)));
}
