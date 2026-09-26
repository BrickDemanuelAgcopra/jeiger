/**
 * `BUSINESS_PUBLIC_API`'s implementation — see the port for the contract.
 *
 * One page is one keyset query for the ids, then the same batch reads the
 * search indexer uses (`findManyWithPins`, `categoriesForMany`), so a page of a
 * hundred listings is a handful of queries rather than a hundred projections.
 * The open state is computed per listing because it is a function of the
 * listing's own special hours and zone; a page is bounded by
 * `public_api.page_size_max`.
 */

import { Injectable } from '@nestjs/common';
import {
  PUBLIC_BUSINESS_STATUSES,
  PUBLIC_PRODUCT_STATUSES,
  type CurrencyCode,
  type PublicApiPlace,
  type PublicApiProduct,
} from '@jeiger/contracts';

import { BusinessStore } from '../business.store.js';
import type { BusinessRow } from '../entities/business.entity.js';
import { HoursService } from '../hours/hours.service.js';
import type { ProductRow } from '../products/entities/product.entity.js';
import { ProductStore } from '../products/product.store.js';
import type {
  BusinessPublicApiPort,
  PublicPage,
  PublicPlacesQuery,
  PublicProductsQuery,
} from './business-public-api.port.js';

@Injectable()
export class BusinessPublicApiSource implements BusinessPublicApiPort {
  constructor(
    private readonly businessStore: BusinessStore,
    private readonly productStore: ProductStore,
    private readonly hours: HoursService,
  ) {}

  async place(id: string, now = new Date()): Promise<PublicApiPlace | null> {
    const [place] = await this.project([id], now);
    return place ?? null;
  }

  async places(query: PublicPlacesQuery, now = new Date()): Promise<PublicPage<PublicApiPlace>> {
    const ids = await this.businessStore.publicPage({ ...query, limit: query.limit + 1 });
    const page = ids.slice(0, query.limit);
    return {
      items: await this.project(page, now),
      nextAfter: ids.length > query.limit ? (page.at(-1) ?? null) : null,
    };
  }

  async product(id: string): Promise<PublicApiProduct | null> {
    const [row] = await this.productStore.publicPage({ ids: [id], after: null, limit: 1 });
    return row === undefined ? null : toPublicProduct(row);
  }

  async products(query: PublicProductsQuery): Promise<PublicPage<PublicApiProduct>> {
    const rows = await this.productStore.publicPage({ ...query, limit: query.limit + 1 });
    const page = rows.slice(0, query.limit);
    return {
      items: page.map(toPublicProduct),
      nextAfter: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  private async project(ids: readonly string[], now: Date): Promise<PublicApiPlace[]> {
    if (ids.length === 0) return [];
    const [found, categories] = await Promise.all([
      this.businessStore.findManyWithPins(ids),
      this.businessStore.categoriesForMany(ids),
    ]);
    const places: PublicApiPlace[] = [];
    for (const id of ids) {
      const entry = found.get(id);
      if (entry === undefined || !PUBLIC_BUSINESS_STATUSES.includes(entry.row.status)) continue;
      const own = categories.filter((category) => category.businessId === id);
      // oxlint-disable-next-line no-await-in-loop -- bounded by the page size; each reads its own hours.
      places.push(await this.toPublicPlace(entry.row, entry.coordinates, own, now));
    }
    return places;
  }

  private async toPublicPlace(
    row: BusinessRow,
    coordinates: PublicApiPlace['coordinates'],
    categories: readonly { categoryId: string; isPrimary: boolean }[],
    now: Date,
  ): Promise<PublicApiPlace> {
    const [open, timezone] = await Promise.all([
      this.hours.openState(row, now),
      this.hours.timezoneOf(row),
    ]);
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      specialties: [...row.specialties],
      address: row.address,
      coordinates: coordinates ?? null,
      locationId: row.locationId,
      phone: row.phone,
      website: row.website,
      email: row.email,
      priceLevel: row.priceLevel,
      yearsInBusiness: row.yearsInBusiness,
      categoryIds: categories.map((category) => category.categoryId),
      primaryCategoryId: categories.find((category) => category.isPrimary)?.categoryId ?? null,
      highlights: [...row.highlights],
      timezone,
      openNow: open === null ? null : open.state === 'open',
      verified: row.verifiedAt !== null,
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

function toPublicProduct(row: ProductRow): PublicApiProduct {
  if (!PUBLIC_PRODUCT_STATUSES.includes(row.status)) {
    throw new Error(`product ${row.id} left the public page query with status ${row.status}`);
  }
  return {
    id: row.id,
    businessId: row.businessId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    priceMinor: row.priceMinor === null ? null : Number(row.priceMinor),
    currency: row.currency as CurrencyCode,
    categoryId: row.categoryId,
    tags: [...row.tags],
    stockStatus: row.stockStatus,
    url: row.url,
    featured: row.featured,
    updatedAt: row.updatedAt.toISOString(),
  };
}
