import 'server-only';

/**
 * Monetization ▸ White-label Brands — the reads (TASK-107e · `MON-4`; P107a's
 * `/admin/brands`, P107i's `…/:brandId/rev-share` and `/admin/brand-payouts`),
 * each parsed with its contracts wire schema so a shape the API changes fails
 * here as "unavailable" rather than drawing a wrong figure (the P51 rule).
 *
 * Every route here asks `permission.plan.read` (PRD §12 q1174), the partner
 * registry's read; it is non-mutating, so the Read-only Auditor sees the whole
 * console. The writes are `brands.actions.ts`, on `permission.finance.manage`.
 * The cross-brand revenue split is `revenueBy('brand', …)` in
 * `server/monetization.ts`, on `permission.analytics.view`.
 */

import {
  BrandDomainListSchema,
  BrandFeatureSetSchema,
  BrandListSchema,
  BrandPayoutListSchema,
  BrandPayoutSchema,
  BrandRevShareSchema,
  BrandSchema,
  BrandSettingsSchema,
  type Brand,
  type BrandDomainList,
  type BrandFeatureSet,
  type BrandList,
  type BrandPayout,
  type BrandPayoutList,
  type BrandPayoutStatus,
  type BrandRevShare,
  type BrandSettings,
  type BrandState,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

/** One page of each list, under the API's maximum of 100. */
export const BRAND_PAGE_SIZE = 25;

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const shape = schema.safeParse(result.data);
  return shape.success ? { ok: true, data: shape.data } : { ok: false, reason: 'unavailable' };
}

const brandBase = (id: string): string => `/admin/brands/${encodeURIComponent(id)}`;

/** The registry, newest first, by state. */
export function listBrands(filter: {
  readonly state?: BrandState;
  readonly operatorPartnerId?: string;
  readonly after?: string;
  readonly limit?: number;
}): Promise<ReadResult<BrandList>> {
  return parsed(
    `/admin/brands${queryString({
      state: filter.state,
      operatorPartnerId: filter.operatorPartnerId,
      after: filter.after,
      limit: filter.limit ?? BRAND_PAGE_SIZE,
    })}`,
    BrandListSchema,
  );
}

/**
 * The names the revenue split is drawn with: the newest 100 brands, the API's
 * largest page. A bucket of a brand outside it is said by its id.
 */
export async function brandNames(): Promise<
  ReadonlyMap<string, { readonly name: string; readonly slug: string }>
> {
  const page = await listBrands({ limit: 100 });
  return new Map(
    page.ok
      ? page.data.items.map((brand) => [brand.id, { name: brand.name, slug: brand.slug }])
      : [],
  );
}

export function getBrand(id: string): Promise<ReadResult<Brand>> {
  return parsed(brandBase(id), BrandSchema);
}

export function brandDomains(id: string): Promise<ReadResult<BrandDomainList>> {
  return parsed(`${brandBase(id)}/domains`, BrandDomainListSchema);
}

export function brandSettings(id: string): Promise<ReadResult<BrandSettings>> {
  return parsed(`${brandBase(id)}/settings`, BrandSettingsSchema);
}

export function brandFeatureSet(id: string): Promise<ReadResult<BrandFeatureSet>> {
  return parsed(`${brandBase(id)}/features`, BrandFeatureSetSchema);
}

/** What the operator has earned and not been paid, per currency, and its payouts. */
export function brandRevShare(id: string, after?: string): Promise<ReadResult<BrandRevShare>> {
  return parsed(
    `${brandBase(id)}/rev-share${queryString({ after, limit: BRAND_PAGE_SIZE })}`,
    BrandRevShareSchema,
  );
}

/** Payouts to operators, newest first, by brand and status. */
export function listBrandPayouts(filter: {
  readonly brandId?: string;
  readonly status?: BrandPayoutStatus;
  readonly after?: string;
}): Promise<ReadResult<BrandPayoutList>> {
  return parsed(
    `/admin/brand-payouts${queryString({
      brandId: filter.brandId,
      status: filter.status,
      after: filter.after,
      limit: BRAND_PAGE_SIZE,
    })}`,
    BrandPayoutListSchema,
  );
}

/** One payout with every entry it claimed. */
export function getBrandPayout(id: string): Promise<ReadResult<BrandPayout>> {
  return parsed(`/admin/brand-payouts/${encodeURIComponent(id)}`, BrandPayoutSchema);
}
