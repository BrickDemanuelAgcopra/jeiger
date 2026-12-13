import 'server-only';

/**
 * The product catalogue (`BIZ-3`), as the dashboard reads it.
 *
 * `GET /businesses/:id/products` is the *management* view: it returns every
 * status, including drafts and archived rows, because a catalogue screen that
 * showed only what is live would hide the thing somebody is working on.
 * `/products/search` is the consumer view and is not used here.
 */

import {
  ProductTypePageSchema,
  type ProductServiceTerms,
  type ProductSpec,
  type ProductStatus,
  type ProductType,
  type ProductUnitPricing,
  type ProductVariant,
  type ProductVariantAxes,
  type StockStatus,
} from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export interface ProductView {
  readonly id: string;
  readonly businessId: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string | null;
  /** Integer minor units. Never a float, never divided before rendering. */
  readonly priceMinor: number | null;
  readonly currency: string;
  readonly categoryId: string | null;
  readonly tags: readonly string[];
  readonly images: readonly string[];
  readonly stockStatus: StockStatus;
  readonly url: string | null;
  readonly featured: boolean;
  readonly status: ProductStatus;
  readonly moderationNote: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** TASK-292: on a single product's read only. */
  readonly productTypeId?: string | null;
  readonly specs?: readonly ProductSpec[];
  /** TASK-293: "Contains" and "Price per"; on a single product's read only. */
  readonly unitPricing?: ProductUnitPricing | null;
  /** TASK-294: the variant axes and active combinations; on a single product's read only. */
  readonly variantAxes?: ProductVariantAxes;
  readonly variants?: readonly ProductVariant[];
  /** TASK-296: a service's duration and price type; on a single product's read only. */
  readonly serviceTerms?: ProductServiceTerms | null;
}

export interface ProductPage {
  readonly items: readonly ProductView[];
  readonly total: number;
}

/** `HOME-6`'s card-action counters for one product. */
export interface ProductStats {
  readonly productId: string;
  readonly likes: number;
  readonly wishlists: number;
  readonly rates: number;
  readonly gifts: number;
  readonly createEvents: number;
  readonly shares: number;
  readonly visits: number;
  readonly lastAggregatedAt: string | null;
}

export async function products(
  businessId: string,
  filter: {
    readonly status?: string | undefined;
    readonly q?: string | undefined;
    readonly limit?: number;
    readonly offset?: number;
  } = {},
): Promise<ReadResult<ProductPage>> {
  const query = queryString({
    status: filter.status,
    q: filter.q,
    limit: filter.limit ?? 50,
    offset: filter.offset ?? 0,
  });
  return readApi<ProductPage>(`/businesses/${encodeURIComponent(businessId)}/products${query}`);
}

export async function product(
  businessId: string,
  productId: string,
): Promise<ReadResult<ProductView>> {
  return readApi<ProductView>(
    `/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}`,
  );
}

/**
 * Every active product type with its fields and category links (TASK-292). The
 * editor narrows them to the chosen category with `productTypesForCategory`,
 * the API's own rule, so changing the category needs no second read.
 */
export async function productTypes(): Promise<ReadResult<readonly ProductType[]>> {
  const read = await readApi('/product-types', ProductTypePageSchema);
  return read.ok ? { ok: true, data: read.data.items } : read;
}

export async function productStats(
  businessId: string,
  productId: string,
): Promise<ReadResult<ProductStats>> {
  return readApi<ProductStats>(
    `/businesses/${encodeURIComponent(businessId)}/products/${encodeURIComponent(productId)}/stats`,
  );
}
