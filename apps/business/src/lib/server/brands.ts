import 'server-only';

/**
 * White-label brands, read for the operator's section (TASK-107f · `MON-4`;
 * P107a/b/i's `/businesses/:id/brands/*`, first called here).
 *
 * Every read asks `permission.brand.manage` at the business and none asks the
 * `white_label` switch, so an operator can always read what its storefront is.
 * A brand another business operates is the API's `not_found`, exactly like one
 * that does not exist (ADR-011 §6). Each read is parsed with the contracts wire
 * schema (P51), so a shape this console does not recognise is the `unavailable`
 * panel rather than a half-drawn one.
 */

import {
  BrandDomainListSchema,
  BrandFeatureSetSchema,
  BrandListSchema,
  BrandRevShareSchema,
  BrandRevenueSchema,
  BrandSchema,
  BrandSettingsSchema,
  type Brand,
  type BrandDomainList,
  type BrandFeatureSet,
  type BrandList,
  type BrandRevShare,
  type BrandRevenue,
  type BrandSettings,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}/brands`;

const one = (businessId: string, brandId: string): string =>
  `${base(businessId)}/${encodeURIComponent(brandId)}`;

export async function operatedBrands(
  businessId: string,
  after: string | undefined,
): Promise<ReadResult<BrandList>> {
  return readApi(`${base(businessId)}${queryString({ after })}`, BrandListSchema);
}

export async function operatedBrand(
  businessId: string,
  brandId: string,
): Promise<ReadResult<Brand>> {
  return readApi(one(businessId, brandId), BrandSchema);
}

export async function operatedBrandDomains(
  businessId: string,
  brandId: string,
): Promise<ReadResult<BrandDomainList>> {
  return readApi(`${one(businessId, brandId)}/domains`, BrandDomainListSchema);
}

export async function operatedBrandSettings(
  businessId: string,
  brandId: string,
): Promise<ReadResult<BrandSettings>> {
  return readApi(`${one(businessId, brandId)}/settings`, BrandSettingsSchema);
}

export async function operatedBrandFeatures(
  businessId: string,
  brandId: string,
): Promise<ReadResult<BrandFeatureSet>> {
  return readApi(`${one(businessId, brandId)}/features`, BrandFeatureSetSchema);
}

/** The brand's own money over `[from, to)`, by stream and currency (ADR-170 §5). */
export async function operatedBrandRevenue(
  businessId: string,
  brandId: string,
  window: { readonly from: string; readonly to: string },
): Promise<ReadResult<BrandRevenue>> {
  return readApi(
    `${one(businessId, brandId)}/revenue${queryString({ from: window.from, to: window.to })}`,
    BrandRevenueSchema,
  );
}

/** What the operator has earned and not been paid, and its payouts (ADR-171). */
export async function operatedBrandRevShare(
  businessId: string,
  brandId: string,
  after: string | undefined,
): Promise<ReadResult<BrandRevShare>> {
  return readApi(
    `${one(businessId, brandId)}/rev-share${queryString({ after })}`,
    BrandRevShareSchema,
  );
}
