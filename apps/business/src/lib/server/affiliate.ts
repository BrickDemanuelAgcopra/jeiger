import 'server-only';

/**
 * A business's affiliate program, read for the two affiliate sections
 * (TASK-106p · `MON-4`; P106c's routes, first called here).
 *
 * Every read is parsed with the contracts wire schema through `readApi`, so a
 * shape this console does not recognise is the `unavailable` panel. The
 * standing and the links ask `permission.marketing.manage`, the earnings
 * `permission.billing.manage` (PRD §12 q1114); a business that is not a
 * partner answers the lists 404, which `readApi` keeps as `not_found`.
 *
 * "Find what to link" reads the **public** listing and product routes a
 * visitor reads, so it can find nothing a visitor could not.
 */

import {
  BusinessAffiliatePayoutsSchema,
  AffiliateConversionListSchema,
  AffiliateLinkListSchema,
  BusinessAffiliateSchema,
  ProductSearchResultSchema,
  type AffiliateConversionList,
  type AffiliateLinkList,
  type BusinessAffiliatePayouts,
  type BusinessAffiliate,
} from '@jeiger/contracts';
import { z } from 'zod';

import type { FindQuery } from '@/lib/affiliate-view';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

/** Whether this business is a partner, and its contract. */
export async function affiliateStanding(
  businessId: string,
): Promise<ReadResult<BusinessAffiliate>> {
  return readApi(`${base(businessId)}/affiliate`, BusinessAffiliateSchema);
}

export async function affiliateLinks(
  businessId: string,
  after: string | undefined,
): Promise<ReadResult<AffiliateLinkList>> {
  return readApi(
    `${base(businessId)}/affiliate-links${queryString({ after })}`,
    AffiliateLinkListSchema,
  );
}

export async function affiliateConversions(
  businessId: string,
  after: string | undefined,
): Promise<ReadResult<AffiliateConversionList>> {
  return readApi(
    `${base(businessId)}/affiliate-conversions${queryString({ after })}`,
    AffiliateConversionListSchema,
  );
}

/**
 * What this business is owed per currency and its payouts (TASK-106u; P106i's
 * route, first called here). Billing, like the earnings; 404 for a business
 * that is not a partner.
 */
export async function affiliatePayouts(
  businessId: string,
  after: string | undefined,
): Promise<ReadResult<BusinessAffiliatePayouts>> {
  return readApi(
    `${base(businessId)}/affiliate-payouts${queryString({ after })}`,
    BusinessAffiliatePayoutsSchema,
  );
}

/** The fields of the public listing and product this page needs. */
const PublicListingSchema = z.object({ id: z.uuid(), name: z.string(), slug: z.string() });
export type PublicListing = z.infer<typeof PublicListingSchema>;
const PublicProductSchema = z.object({
  id: z.uuid(),
  businessId: z.uuid(),
  name: z.string(),
});
export type PublicProduct = z.infer<typeof PublicProductSchema>;

/** What "Find what to link" found: a listing and its live products, or one product. */
export type FoundTarget =
  | {
      readonly kind: 'venue';
      readonly listing: PublicListing;
      readonly products: readonly PublicProduct[];
    }
  | { readonly kind: 'product'; readonly product: PublicProduct };

/** The most products a listing offers to pick from (the public search's own cap). */
const PRODUCT_PICK_LIMIT = 100;

async function listing(idOrSlug: string): Promise<PublicListing | null> {
  const read = await readApi(`/businesses/${encodeURIComponent(idOrSlug)}`, PublicListingSchema);
  return read.ok ? read.data : null;
}

async function product(id: string): Promise<PublicProduct | null> {
  const read = await readApi(`/products/${encodeURIComponent(id)}`, PublicProductSchema);
  return read.ok ? read.data : null;
}

async function productsOf(businessId: string): Promise<readonly PublicProduct[]> {
  const read = await readApi(
    `/products/search${queryString({ businessId, limit: PRODUCT_PICK_LIMIT })}`,
    ProductSearchResultSchema,
  );
  return read.ok
    ? read.data.items.map((item) => ({ id: item.id, businessId: item.businessId, name: item.name }))
    : [];
}

/** Resolve a pasted address or id to something a link can point at, or `null`. */
export async function findTarget(query: FindQuery): Promise<FoundTarget | null> {
  if (query.kind !== 'product') {
    const found = await listing(query.kind === 'venue' ? query.idOrSlug : query.id);
    if (found !== null) {
      return { kind: 'venue', listing: found, products: await productsOf(found.id) };
    }
    if (query.kind === 'venue') return null;
  }
  const one = await product(query.id);
  return one === null ? null : { kind: 'product', product: one };
}
