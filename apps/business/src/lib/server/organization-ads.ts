import 'server-only';

/**
 * An organization's advertising reads (P101i · `ADS-3` over P101c's
 * `/organizations/:id/ads/*`). Each is parsed with the strict contracts schema
 * the API answers in (P51), so a drifted response is "unavailable" rather than
 * a half-drawn page. Contracts and campaigns ask `permission.marketing.manage`
 * at the organization; invoices `permission.billing.manage`.
 */

import {
  AdAttributionReportSchema,
  AdAudienceListSchema,
  AdAudienceSchema,
  AdCampaignListSchema,
  AdCampaignSchema,
  AdContractInvoiceListSchema,
  AdCreativeVariantListSchema,
  AdCreativeVariantSchema,
  AdContractListSchema,
  AdConversionKeyListSchema,
  AdReportSchema,
  AdTrackingNumberListSchema,
  type AdAttributionReport,
  type AdAudience,
  type AdCampaign,
  type AdContract,
  type AdContractInvoice,
  type AdCreativeVariant,
  type AdConversionKey,
  type AdReport,
  type AdTrackingNumber,
  type OrganizationLocation,
} from '@jeiger/contracts';

import { CampaignLocationBudgetsSchema, type CampaignLocationBudget } from '@jeiger/contracts';

import { adsApiBase, organizationAds } from '@/lib/ads-owner';
import { locationsOf } from '@/lib/server/organizations';
import { products } from '@/lib/server/products';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (organizationId: string): string => adsApiBase(organizationAds(organizationId));

export async function organizationContracts(
  organizationId: string,
): Promise<ReadResult<readonly AdContract[]>> {
  const read = await readApi(`${base(organizationId)}/contracts`, AdContractListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function organizationCampaigns(
  organizationId: string,
): Promise<ReadResult<readonly AdCampaign[]>> {
  const read = await readApi(`${base(organizationId)}/campaigns`, AdCampaignListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function organizationCampaign(
  organizationId: string,
  campaignId: string,
): Promise<ReadResult<AdCampaign>> {
  return readApi(
    `${base(organizationId)}/campaigns/${encodeURIComponent(campaignId)}`,
    AdCampaignSchema,
  );
}

export async function organizationCampaignReport(
  organizationId: string,
  campaignId: string,
  range: { readonly from: string; readonly to: string },
): Promise<ReadResult<AdReport>> {
  return readApi(
    `${base(organizationId)}/campaigns/${encodeURIComponent(campaignId)}/report${queryString(range)}`,
    AdReportSchema,
  );
}

export async function organizationAdInvoices(
  organizationId: string,
): Promise<ReadResult<readonly AdContractInvoice[]>> {
  const read = await readApi(`${base(organizationId)}/invoices`, AdContractInvoiceListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

/** P101g's audiences — the campaign form offers them; building one is TASK-101l's. */
export async function organizationAudiences(
  organizationId: string,
): Promise<ReadResult<readonly AdAudience[]>> {
  const read = await readApi(`${base(organizationId)}/audiences`, AdAudienceListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export interface CampaignFormChoices {
  readonly locations: readonly { readonly id: string; readonly label: string }[];
  readonly locationProducts: readonly { readonly id: string; readonly label: string }[];
  /** `null` when the audiences could not be read. */
  readonly audiences: readonly { readonly id: string; readonly label: string }[] | null;
}

/** The most locations the form offers (and reads products for); more is q1009. */
export const CAMPAIGN_FORM_LOCATIONS_MAX = 25;

/** "Name · STORE-01", the way the routing and campaign forms name a location. */
function locationLabel(location: OrganizationLocation): string {
  return [location.businessName ?? location.businessId, location.storeCode]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/**
 * What the campaign form offers: the organization's active locations, each
 * one's live products (a Spotlight's subject), and its audiences. A location
 * whose products cannot be read offers none rather than failing the form; the
 * API still refuses a subject that is not the organization's.
 */
export async function campaignFormChoices(organizationId: string): Promise<CampaignFormChoices> {
  const [locations, audiences] = await Promise.all([
    locationsOf(organizationId),
    organizationAudiences(organizationId),
  ]);
  const active = (locations.ok ? locations.data : [])
    .filter((location) => location.status === 'active')
    .slice(0, CAMPAIGN_FORM_LOCATIONS_MAX);
  const pages = await Promise.all(
    active.map(async (location) => ({
      location,
      page: await products(location.businessId, { status: 'active', limit: 50 }),
    })),
  );
  return {
    locations: active.map((location) => ({
      id: location.businessId,
      label: locationLabel(location),
    })),
    locationProducts: pages.flatMap(({ location, page }) =>
      page.ok
        ? page.data.items.map((item) => ({
            id: item.id,
            label: `${locationLabel(location)} — ${item.name}`,
          }))
        : [],
    ),
    audiences: audiences.ok
      ? audiences.data.map((audience) => ({ id: audience.id, label: audience.name }))
      : null,
  };
}

/* ------------------------------------------- P101k: offline attribution */

/** The organization's Conversion API keys, newest first — a hint each, never a secret. */
export async function conversionKeys(
  organizationId: string,
): Promise<ReadResult<readonly AdConversionKey[]>> {
  const read = await readApi(`${base(organizationId)}/conversion-keys`, AdConversionKeyListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function campaignTrackingNumbers(
  organizationId: string,
  campaignId: string,
): Promise<ReadResult<readonly AdTrackingNumber[]>> {
  const read = await readApi(
    `${base(organizationId)}/campaigns/${encodeURIComponent(campaignId)}/tracking-numbers`,
    AdTrackingNumberListSchema,
  );
  return read.ok ? { ok: true, data: read.data.items } : read;
}

/** Conversions reported, store visits and tracked calls by the campaign's own day. */
export async function campaignOfflineFigures(
  organizationId: string,
  campaignId: string,
  range: { readonly from: string; readonly to: string },
): Promise<ReadResult<AdAttributionReport>> {
  return readApi(
    `${base(organizationId)}/campaigns/${encodeURIComponent(campaignId)}/attribution${queryString(range)}`,
    AdAttributionReportSchema,
  );
}

/* ------------------------------------------- P101l: audiences, creatives */

export async function organizationAudience(
  organizationId: string,
  audienceId: string,
): Promise<ReadResult<AdAudience>> {
  return readApi(
    `${base(organizationId)}/audiences/${encodeURIComponent(audienceId)}`,
    AdAudienceSchema,
  );
}

export async function campaignCreatives(
  organizationId: string,
  campaignId: string,
): Promise<ReadResult<readonly AdCreativeVariant[]>> {
  const read = await readApi(
    `${base(organizationId)}/campaigns/${encodeURIComponent(campaignId)}/creatives`,
    AdCreativeVariantListSchema,
  );
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function campaignCreative(
  organizationId: string,
  campaignId: string,
  variantId: string,
): Promise<ReadResult<AdCreativeVariant>> {
  return readApi(
    `${base(organizationId)}/campaigns/${encodeURIComponent(campaignId)}/creatives/${encodeURIComponent(variantId)}`,
    AdCreativeVariantSchema,
  );
}

/** The creatives that name a listing as their co-brand partner — those waiting first (`permission.marketing.manage` there). */
export async function coBrandingQueue(
  businessId: string,
): Promise<ReadResult<readonly AdCreativeVariant[]>> {
  const read = await readApi(
    `/businesses/${encodeURIComponent(businessId)}/ads/co-branding`,
    AdCreativeVariantListSchema,
  );
  return read.ok ? { ok: true, data: read.data.items } : read;
}

/** TASK-335 · a brand campaign's daily budget per location. */
export async function campaignLocationBudgets(
  organizationId: string,
  campaignId: string,
): Promise<ReadResult<readonly CampaignLocationBudget[]>> {
  const read = await readApi(
    `${base(organizationId)}/campaigns/${encodeURIComponent(campaignId)}/location-budgets`,
    CampaignLocationBudgetsSchema,
  );
  return read.ok ? { ok: true, data: read.data.budgets } : read;
}
