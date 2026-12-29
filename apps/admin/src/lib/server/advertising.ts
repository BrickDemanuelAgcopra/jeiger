import 'server-only';

/**
 * Advertising ▸ Boosts/Spotlights (P87e · TASK-087e; feature map §11 row 12,
 * §26, §39, §40 Advertising ▸ Boosts/Spotlights; ADR-106).
 *
 * Three reads under `permission.ad.read`, each parsed with its contracts wire
 * schema (P51):
 *
 * - `GET /admin/ads/packages` — every promotion package, on sale or not, with
 *   every country price. This is the console TASK-095's line names for "the
 *   packages CRUD", built early because `EVT-10`'s Event Boost has **no other
 *   way to be put on sale**: `ad_packages` ships empty, so without this screen
 *   the feature is unreachable from any browser (P86c's rule).
 * - `GET /admin/ads/campaigns?kind=event_boost` — the boosts themselves. The
 *   review queue is Advertising ▸ Campaigns (P95, `adCampaign` below); the
 *   boosts list is read-only and links there.
 * - `GET /admin/ads/rules` — the `ads.*` keys resolved, with `unset` for a key
 *   nobody has written. Explained here (P54) and edited through the config
 *   editor on the one screen `lib/ad-consoles.ts` names for each key.
 *
 * ## Two schemas that had no caller until now
 *
 * `AdCampaignPageSchema` and `AdPackageListSchema` were added at P87e because
 * the list routes answer `{items, total}` and `{items}` and the only existing
 * schema, `AdCampaignListSchema`, is `.strict()` and would refuse `total`. A
 * `.strict()` schema nothing parses with has already drifted — the sixth
 * sighting of that rule (PRD §12 q630).
 */

import {
  AdAdvertiserPageSchema,
  AdCampaignDetailSchema,
  AdCampaignPageSchema,
  AdCreditsSchema,
  AdInvoicePageSchema,
  AdPackageListSchema,
  AdReportSchema,
  CampaignLocationBudgetsSchema,
  type AdAdvertiserPage,
  type AdAdvertiserStatus,
  type AdCampaignDetail,
  type AdCampaignPage,
  type AdCampaignKind,
  type AdCampaignStatus,
  type AdCredits,
  type AdInvoicePage,
  type AdPackageList,
  type AdReport,
  type CampaignLocationBudgets,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const value = schema.safeParse(result.data);
  return value.success ? { ok: true, data: value.data } : { ok: false, reason: 'unavailable' };
}

/** Every package, active or not — an operator has to see what is off sale to put it back on. */
export async function adPackages(): Promise<ReadResult<AdPackageList>> {
  return parsed(await readApi<unknown>('/admin/ads/packages'), AdPackageListSchema);
}

export async function adCampaignPage(filter: {
  readonly kind?: AdCampaignKind | undefined;
  readonly status?: AdCampaignStatus | undefined;
  readonly businessId?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}): Promise<ReadResult<AdCampaignPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/ads/campaigns${queryString({
        kind: filter.kind,
        status: filter.status,
        businessId: filter.businessId,
        limit: filter.limit ?? 50,
        offset: filter.offset ?? 0,
      })}`,
    ),
    AdCampaignPageSchema,
  );
}

/** `GET /admin/ads/campaigns/:id` — P95, the campaign and its status log. */
export async function adCampaign(campaignId: string): Promise<ReadResult<AdCampaignDetail>> {
  return parsed(
    await readApi<unknown>(`/admin/ads/campaigns/${encodeURIComponent(campaignId)}`),
    AdCampaignDetailSchema,
  );
}

/** `GET /admin/ads/advertisers` — P95. A business that has bought on credit. */
export async function adAdvertisers(filter: {
  readonly status?: AdAdvertiserStatus | undefined;
  readonly offset: number;
  readonly limit: number;
}): Promise<ReadResult<AdAdvertiserPage>> {
  return parsed(
    await readApi<unknown>(`/admin/ads/advertisers${queryString(filter)}`),
    AdAdvertiserPageSchema,
  );
}

/** `GET /admin/ads/campaigns/:id/report` — TASK-320, the report its advertiser reads. */
export async function adCampaignReport(
  campaignId: string,
  range: { readonly from: string; readonly to: string },
): Promise<ReadResult<AdReport>> {
  return parsed(
    await readApi<unknown>(
      `/admin/ads/campaigns/${encodeURIComponent(campaignId)}/report${queryString(range)}`,
    ),
    AdReportSchema,
  );
}

/**
 * `GET /admin/ads/campaigns/:id/location-budgets` — TASK-335, a brand campaign's daily budget per
 * location as its organization stated it. A read of its own: the campaign's wire shape is the
 * phone's too and gains no field.
 */
export async function adCampaignLocationBudgets(
  campaignId: string,
): Promise<ReadResult<CampaignLocationBudgets>> {
  return parsed(
    await readApi<unknown>(
      `/admin/ads/campaigns/${encodeURIComponent(campaignId)}/location-budgets`,
    ),
    CampaignLocationBudgetsSchema,
  );
}

/** `GET /admin/ads/invoices` — TASK-320, one business's advertising invoices, newest first. */
export async function adInvoicesOf(businessId: string): Promise<ReadResult<AdInvoicePage>> {
  return parsed(
    await readApi<unknown>(`/admin/ads/invoices${queryString({ businessId, limit: 50 })}`),
    AdInvoicePageSchema,
  );
}

/** `GET /admin/ads/advertisers/:businessId/credits` — TASK-318's ledger, per advertiser. */
export async function adCredits(businessId: string): Promise<ReadResult<AdCredits>> {
  return parsed(
    await readApi<unknown>(`/admin/ads/advertisers/${encodeURIComponent(businessId)}/credits`),
    AdCreditsSchema,
  );
}

/** One `ads.*` key as the API resolved it; `unset` means nobody has written a row. */
export const AdRuleSchema = z
  .object({ key: z.string(), value: z.unknown(), unset: z.boolean() })
  .strict();
export type AdRule = z.infer<typeof AdRuleSchema>;

const AdRulesSchema = z.object({ keys: z.array(AdRuleSchema) }).strict();

export async function adRules(): Promise<ReadResult<{ keys: AdRule[] }>> {
  return parsed(await readApi<unknown>('/admin/ads/rules'), AdRulesSchema);
}
