import 'server-only';

/**
 * A business's advertising, read for the Ads console (P93a · `ADS-1`,
 * `ADS-2`; P79's routes, first called here).
 *
 * Every read is **parsed with the contracts wire schema** (P51's rule: a
 * `.strict()` schema nothing parses with has already drifted), through
 * `readApi(path, schema)`, so a shape this console does not recognise is the
 * `unavailable` panel rather than a half-drawn one.
 *
 * The permissions are the API's: the advertiser, campaigns, reports and
 * suggestions ask `permission.marketing.manage` at the business; the invoices
 * ask `permission.billing.manage`. A page reading both gets a `forbidden` for
 * the half it may not see and says so.
 */

import {
  AdAdvertiserSchema,
  AdCampaignListSchema,
  AdCampaignReviewSchema,
  AdCampaignSchema,
  AdCreditsSchema,
  AdInvoiceListSchema,
  AdPackageListSchema,
  AdReportSchema,
  AdSuggestionListSchema,
  AdTargetingOptionsSchema,
  type AdAdvertiser,
  type AdCampaign,
  type AdCampaignReview,
  type AdCredits,
  type AdInvoice,
  type AdPackage,
  type AdReport,
  type AdSuggestion,
  type AdTargetingOptions,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}/ads`;

export async function advertiser(businessId: string): Promise<ReadResult<AdAdvertiser>> {
  return readApi(`${base(businessId)}/advertiser`, AdAdvertiserSchema);
}

/**
 * TASK-316 · what the campaign form offers this business to aim at. A failed
 * read is an empty answer: the form then draws no picker and keeps whatever a
 * campaign already carries.
 */
export async function targetingOptions(
  businessId: string,
  locale: string,
): Promise<AdTargetingOptions> {
  const read = await readApi(
    `${base(businessId)}/targeting-options?locale=${encodeURIComponent(locale)}`,
    AdTargetingOptionsSchema,
  );
  return read.ok ? read.data : { categories: [], locations: [], interests: [] };
}

export async function campaigns(businessId: string): Promise<ReadResult<readonly AdCampaign[]>> {
  const read = await readApi(`${base(businessId)}/campaigns`, AdCampaignListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function campaign(
  businessId: string,
  campaignId: string,
): Promise<ReadResult<AdCampaign>> {
  return readApi(
    `${base(businessId)}/campaigns/${encodeURIComponent(campaignId)}`,
    AdCampaignSchema,
  );
}

/** TASK-319 · what the reviewer decided about the creative, and the rule a rejection names. */
export async function campaignReview(
  businessId: string,
  campaignId: string,
): Promise<ReadResult<AdCampaignReview>> {
  return readApi(
    `${base(businessId)}/campaigns/${encodeURIComponent(campaignId)}/review`,
    AdCampaignReviewSchema,
  );
}

export async function campaignReport(
  businessId: string,
  campaignId: string,
  range: { readonly from: string; readonly to: string },
): Promise<ReadResult<AdReport>> {
  return readApi(
    `${base(businessId)}/campaigns/${encodeURIComponent(campaignId)}/report${queryString(range)}`,
    AdReportSchema,
  );
}

export async function campaignSuggestions(
  businessId: string,
  campaignId: string,
): Promise<ReadResult<readonly AdSuggestion[]>> {
  const read = await readApi(
    `${base(businessId)}/campaigns/${encodeURIComponent(campaignId)}/suggestions`,
    AdSuggestionListSchema,
  );
  return read.ok ? { ok: true, data: read.data.items } : read;
}

/** TASK-318 · the advertiser's ad credits: what is left per currency, and the entries. */
export async function adCredits(businessId: string): Promise<ReadResult<AdCredits>> {
  return readApi(`${base(businessId)}/credits`, AdCreditsSchema);
}

export async function adInvoices(businessId: string): Promise<ReadResult<readonly AdInvoice[]>> {
  const read = await readApi(`${base(businessId)}/invoices`, AdInvoiceListSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

/**
 * The promotion packages on sale, each carrying **one** price — the listing's.
 *
 * `GET /ads/packages` prices for `?country=` when given and for the request's
 * edge country otherwise; a manager abroad would be shown the wrong market's
 * price, so the listing's own country (`MyBusiness.country`, from its address)
 * is passed. `POST …/ads/promotions` charges the region of the listing's
 * *location* (`AdSubjectsService.placeOf`), which is the same country for any
 * listing whose address and place agree — PRD §12 q833 records the case where
 * they do not. The checkout shows the amount the API actually charged before
 * the card is confirmed, so nobody pays a price they were not shown.
 */
export async function adPackages(
  country: string | null,
): Promise<ReadResult<readonly AdPackage[]>> {
  const read = await readApi(
    `/ads/packages${queryString({ country: country ?? undefined })}`,
    AdPackageListSchema,
  );
  return read.ok ? { ok: true, data: read.data.items } : read;
}
