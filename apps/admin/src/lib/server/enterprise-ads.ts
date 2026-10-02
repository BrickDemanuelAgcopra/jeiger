import 'server-only';

/**
 * The reads behind §40 Advertising ▸ Enterprise Ads, ▸ Audiences and
 * ▸ Attribution (P101j), every one under `permission.ad.read` and parsed with
 * the strict contracts schema, so a drifted response reads as "unavailable"
 * rather than as a broken page (P51).
 */

import {
  AdAttributionReportSchema,
  AdAudiencePageSchema,
  AdAudienceSchema,
  AdContractPageSchema,
  AdContractSchema,
  AdCreativeVariantPageSchema,
  AdCreativeVariantSchema,
  AdTrackingNumberListSchema,
  EnterpriseAdProductCatalogueSchema,
  type AdAttributionReport,
  type AdAudience,
  type AdAudiencePage,
  type AdContract,
  type AdContractPage,
  type AdContractStatus,
  type AdCreativeVariant,
  type AdCreativeVariantPage,
  type AdCreativeVariantStatus,
  type AdTrackingNumberList,
  type EnterpriseAdProductCatalogue,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export const ENTERPRISE_ADS_PAGE_SIZE = 25;

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

export async function enterpriseProducts(): Promise<ReadResult<EnterpriseAdProductCatalogue>> {
  return parsed(
    await readApi<unknown>('/admin/ads/enterprise-products'),
    EnterpriseAdProductCatalogueSchema,
  );
}

export async function contractPage(query: {
  readonly status: AdContractStatus | undefined;
  readonly organizationId?: string | undefined;
  readonly offset: number;
}): Promise<ReadResult<AdContractPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/ads/contracts${queryString({
        status: query.status,
        organizationId: query.organizationId,
        limit: ENTERPRISE_ADS_PAGE_SIZE,
        offset: query.offset,
      })}`,
    ),
    AdContractPageSchema,
  );
}

export async function readContract(contractId: string): Promise<ReadResult<AdContract>> {
  return parsed(
    await readApi<unknown>(`/admin/ads/contracts/${encodeURIComponent(contractId)}`),
    AdContractSchema,
  );
}

export async function audiencePage(query: {
  readonly organizationId: string | undefined;
  readonly offset: number;
}): Promise<ReadResult<AdAudiencePage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/ads/audiences${queryString({
        organizationId: query.organizationId,
        limit: ENTERPRISE_ADS_PAGE_SIZE,
        offset: query.offset,
      })}`,
    ),
    AdAudiencePageSchema,
  );
}

export async function readAudience(audienceId: string): Promise<ReadResult<AdAudience>> {
  return parsed(
    await readApi<unknown>(`/admin/ads/audiences/${encodeURIComponent(audienceId)}`),
    AdAudienceSchema,
  );
}

export async function creativePage(query: {
  readonly status: AdCreativeVariantStatus | undefined;
  readonly offset: number;
}): Promise<ReadResult<AdCreativeVariantPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/ads/creatives${queryString({
        status: query.status,
        limit: ENTERPRISE_ADS_PAGE_SIZE,
        offset: query.offset,
      })}`,
    ),
    AdCreativeVariantPageSchema,
  );
}

export async function readCreative(variantId: string): Promise<ReadResult<AdCreativeVariant>> {
  return parsed(
    await readApi<unknown>(`/admin/ads/creatives/${encodeURIComponent(variantId)}`),
    AdCreativeVariantSchema,
  );
}

export async function trackingNumbers(query: {
  readonly organizationId: string | undefined;
}): Promise<ReadResult<AdTrackingNumberList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/ads/tracking-numbers${queryString({ organizationId: query.organizationId })}`,
    ),
    AdTrackingNumberListSchema,
  );
}

export async function campaignAttribution(
  campaignId: string,
  range: { readonly from: string; readonly to: string },
): Promise<ReadResult<AdAttributionReport>> {
  return parsed(
    await readApi<unknown>(
      `/admin/ads/campaigns/${encodeURIComponent(campaignId)}/attribution${queryString(range)}`,
    ),
    AdAttributionReportSchema,
  );
}
