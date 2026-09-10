/**
 * A `ProductRow` as the wire shape.
 *
 * One function, used by three controllers, for the reason the projection lives
 * outside the controllers at all: the dashboard, the public card and the §40
 * queue all render the same product, and three hand-written mappings would
 * eventually disagree about whether `moderationNote` is public.
 *
 * It is not: {@link toProductResponse} is the *owner and administrator* view,
 * and the public route drops the note. The masonry card is
 * {@link toProductSummary}, which is a different and much smaller shape —
 * `HOME-2` names exactly three things on it.
 *
 * `priceMinor` becomes a number here, through `toMinor`, which throws rather
 * than rounds. That is the only conversion in this file and it is the one that
 * matters (CLAUDE.md, "float money").
 */

import type { ProductSummary } from '@jeiger/contracts';

import { toMinor, type ProductSearchRow } from './product.store.js';
import type { ProductRow } from './entities/product.entity.js';
import type { ProductResponse } from './dto/product.dto.js';

/** The dashboard and admin view: every column, including the moderation note. */
export function toProductResponse(row: ProductRow): ProductResponse {
  return {
    id: row.id,
    businessId: row.businessId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    priceMinor: toMinor(row.priceMinor),
    currency: row.currency,
    categoryId: row.categoryId,
    tags: row.tags,
    images: row.images,
    stockStatus: row.stockStatus,
    url: row.url,
    featured: row.featured,
    status: row.status,
    moderationNote: row.moderationNote,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The public view.
 *
 * `moderationNote` is why this exists: it is an administrator's words to the
 * owner about why something was rejected, and a rejected product is not public
 * anyway — but a projection that carried the field would leak it the moment
 * somebody made a rejected product visible for a different reason.
 */
export function toPublicProductResponse(row: ProductRow): Omit<ProductResponse, 'moderationNote'> {
  const { moderationNote: _note, ...rest } = toProductResponse(row);
  return rest;
}

/** The masonry card and one Theme-search hit (`HOME-2`, `EVT-5`). */
export function toProductSummary(row: ProductSearchRow): ProductSummary {
  return {
    id: row.id,
    businessId: row.businessId,
    businessName: row.businessName,
    slug: row.slug,
    name: row.name,
    priceMinor: toMinor(row.priceMinor),
    currency: row.currency,
    // The first image is the card. A product with none is legitimate — it is
    // simply not eligible for the masonry, which P23 filters on.
    imageId: row.images[0] ?? null,
    stockStatus: row.stockStatus as ProductSummary['stockStatus'],
    featured: row.featured,
  };
}
