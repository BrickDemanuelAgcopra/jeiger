/**
 * Whose advertising a form or a page is about (P93a's listing ads; P101i's
 * organization advertising over P101c — feature map §26 row 4, §27 row 1
 * "brand & location ads"; ADR-143).
 *
 * The P100i rule for a second owner of an existing section: the campaign moves
 * (submit, pause, resume, cancel) and paying a failed invoice are the same
 * verbs on both owners' routes, so they take one owner value, the owner's id
 * in a hidden field **named after its type**, read back with an exactly-one
 * rule. What differs is drawn by each console (a listing's auction wizard, an
 * organization's contract-priced campaigns).
 *
 * | owner | console | API base | campaigns | invoices |
 * |---|---|---|---|---|
 * | `business` | `/b/:id/ads` | `/businesses/:id/ads` | `permission.marketing.manage` | `permission.billing.manage` |
 * | `organization` | `/o/:id/ads` | `/organizations/:id/ads` | the same, at the organization | the same, at the organization |
 *
 * Pure and free of `server-only`.
 */

import type { PermissionKey } from '@jeiger/contracts';

export const ADS_OWNER_TYPES = ['business', 'organization'] as const;
export type AdsOwnerType = (typeof ADS_OWNER_TYPES)[number];

export interface AdsOwner {
  readonly type: AdsOwnerType;
  readonly id: string;
}

export function businessAds(businessId: string): AdsOwner {
  return { type: 'business', id: businessId };
}

export function organizationAds(organizationId: string): AdsOwner {
  return { type: 'organization', id: organizationId };
}

export const ADS_MARKETING: PermissionKey = 'permission.marketing.manage';
export const ADS_BILLING: PermissionKey = 'permission.billing.manage';

/** The hidden field each owner's id is posted in. */
export const ADS_OWNER_FIELD: Readonly<Record<AdsOwnerType, string>> = {
  business: 'businessId',
  organization: 'organizationId',
};

export function adsOwnerOf(form: FormData): AdsOwner | undefined {
  const named = ADS_OWNER_TYPES.flatMap((type) => {
    const value = form.get(ADS_OWNER_FIELD[type]);
    return typeof value === 'string' && value.length > 0 ? [{ type, id: value }] : [];
  });
  return named.length === 1 ? named[0] : undefined;
}

export function adsOwnerHidden(owner: AdsOwner): Readonly<Record<string, string>> {
  return { [ADS_OWNER_FIELD[owner.type]]: owner.id };
}

/** `BusinessAdsController` and `OrganizationAdsController`. */
export function adsApiBase(owner: AdsOwner): string {
  const root = owner.type === 'business' ? 'businesses' : 'organizations';
  return `/${root}/${encodeURIComponent(owner.id)}/ads`;
}

/** The owner's console section, `''` for its campaigns. */
export function adsConsolePath(owner: AdsOwner, segment = ''): string {
  const root = owner.type === 'business' ? 'b' : 'o';
  const suffix = segment.length === 0 ? '' : `/${segment}`;
  return `/${root}/${encodeURIComponent(owner.id)}/ads${suffix}`;
}

export function adsCampaignConsolePath(owner: AdsOwner, campaignId: string): string {
  return `${adsConsolePath(owner)}/${encodeURIComponent(campaignId)}`;
}

/** Where paying an invoice lands: a listing's Billing tab, an organization's Invoices. */
export function adsInvoicesPath(owner: AdsOwner): string {
  return adsConsolePath(owner, owner.type === 'business' ? 'billing' : 'invoices');
}
