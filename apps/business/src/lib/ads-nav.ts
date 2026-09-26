/**
 * The Ads section's own link row (P93a · `ADS-1`, `ADS-2`).
 *
 * Four routes under one sidebar node, the Reservations arrangement (P81b): the
 * campaigns, a new one, the promotions a business buys outright, and who pays.
 *
 * ## Two permissions, one node
 *
 * The node is drawn on `permission.marketing.manage`, which is what the
 * campaign and promotion routes ask. **Billing** is the exception and says so:
 * `GET …/ads/invoices`, `POST …/invoices/:id/pay` and `PUT …/ads/advertiser`
 * ask `permission.billing.manage` (P79), so a Billing Only member reaches that
 * one tab from the Billing section's link, and a Marketing member who opens it
 * is told which permission it needs rather than shown a button that 403s
 * (P54's rule for two consoles over one record).
 */

import type { PermissionKey } from '@jeiger/contracts';

export const ADS_SEGMENT = 'ads';

export interface AdsTab {
  /** The path under `ads/`. Empty is the campaign list, the section's landing page. */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
  /** What that tab's API routes ask, at the business. */
  readonly permission: PermissionKey;
}

export const ADS_TABS: readonly AdsTab[] = [
  { segment: '', messageKey: 'ads.tabs.campaigns', permission: 'permission.marketing.manage' },
  { segment: 'new', messageKey: 'ads.tabs.new', permission: 'permission.marketing.manage' },
  {
    segment: 'promotions',
    messageKey: 'ads.tabs.promotions',
    permission: 'permission.marketing.manage',
  },
  { segment: 'billing', messageKey: 'ads.tabs.billing', permission: 'permission.billing.manage' },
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
  return ADS_TABS.filter((tab) => permissions.includes(tab.permission));
}
