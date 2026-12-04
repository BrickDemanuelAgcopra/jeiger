/**
 * `product_index` — what a catalogue entry looks like to search (PDD §11,
 * `BIZ-3`, `EVT-5`).
 *
 * The contributor pattern, as `BusinessSearchContributor` does it and for the
 * same reason: this module owns `products`, so this module builds the document.
 *
 * ## A product is only in the index if its *listing* is
 *
 * `load` answers `null` for a product that is not `active` **and** for one
 * whose business is not `published`. The second half is the one worth stating:
 * a live product on a suspended listing would be a Trust & Safety action that
 * search quietly undid, and it is exactly what `ProductStore.search` already
 * refuses on the Postgres side.
 *
 * Suspending, removing or restoring a listing changes no product row and fires
 * no `product.updated`, so this source also names its `dependents` on a
 * business: `business.updated` rewrites the listing's document and then every
 * one of its products' (PRD §12 q69, settled by TASK-257; until then a
 * restored listing's products stayed out of search until a reindex).
 *
 * ## It carries its business's place, not its own
 *
 * A product has no address. It inherits the listing's pin, location path,
 * region and city, which is what makes "products near me" and the masonry's
 * regional slice work at all — and what lets a `?types=product&near=…` search
 * behave like every other one.
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { EMPTY_AGGREGATE, type Category, type VisibleAggregate } from '@jeiger/contracts';

import {
  REVIEW_AGGREGATE_LOOKUP,
  type ReviewAggregateLookup,
} from '../../content/reviews/review-aggregate.port.js';
import { SearchDocumentRegistry } from '../../search/index/document-source.registry.js';
import type {
  SearchDocument,
  SearchDocumentOrDeletion,
} from '../../search/index/search-document.types.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { BusinessStore } from '../business.store.js';
import type { BusinessRow } from '../entities/business.entity.js';
import type { ProductRow } from '../products/entities/product.entity.js';
import { ProductStore } from '../products/product.store.js';
import { LocationService } from '../../geo/locations/location.service.js';

/** The one status a product is publicly reachable in. */
const INDEXED_PRODUCT_STATUS = 'active';
/** …and the one its listing must be in. */
const INDEXED_BUSINESS_STATUS = 'published';

@Injectable()
export class ProductSearchContributor implements OnModuleInit {
  constructor(
    private readonly registry: SearchDocumentRegistry,
    private readonly products: ProductStore,
    private readonly businesses: BusinessStore,
    private readonly categories: CategoryService,
    private readonly locations: LocationService,
    @Inject(REVIEW_AGGREGATE_LOOKUP) private readonly reviews: ReviewAggregateLookup,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      index: 'product',
      load: async (ids) => this.load(ids),
      scan: async (cursor, size) => {
        const ids = await this.products.scanIds(cursor, size);
        return { ids, cursor: ids.length < size ? null : (ids.at(-1) ?? null) };
      },
      // q69: a listing's status decides whether its products are searchable.
      dependents: { business: async (businessId) => this.products.idsForBusiness(businessId) },
    });
  }

  async load(ids: readonly string[]): Promise<SearchDocumentOrDeletion[]> {
    if (ids.length === 0) return [];

    const rows = await this.products.findManyByIds(ids);
    const live = [...rows.values()].filter((row) => row.status === INDEXED_PRODUCT_STATUS);
    if (live.length === 0) return ids.map(() => null);

    const businesses = await this.businesses.findManyWithPins([
      ...new Set(live.map((row) => row.businessId)),
    ]);
    const categoryById = await this.categoryLookup(
      live.map((row) => row.categoryId).filter((id): id is string => id !== null),
    );
    const paths = await this.placeLookup([...businesses.values()].map(({ row }) => row.locationId));
    // One batched read per page, with the display threshold already applied —
    // see `BusinessSearchContributor`.
    const ratings = await this.reviews.aggregatesFor(
      'product',
      live.map((row) => row.id),
    );

    const documents = new Map<string, SearchDocument>();
    for (const row of live) {
      const owner = businesses.get(row.businessId);
      if (owner === undefined || owner.row.status !== INDEXED_BUSINESS_STATUS) continue;

      documents.set(
        row.id,
        this.toDocument(
          row,
          owner.row,
          owner.coordinates,
          row.categoryId === null ? undefined : categoryById.get(row.categoryId),
          paths.get(owner.row.locationId ?? '') ?? { path: [], region: null, city: null },
          ratings.get(row.id) ?? EMPTY_AGGREGATE,
        ),
      );
    }

    return ids.map((id) => documents.get(id) ?? null);
  }

  /* ---------------------------------------------------------------- private */

  private toDocument(
    row: ProductRow,
    business: BusinessRow,
    coordinates: { latitude: number; longitude: number } | null,
    category: Category | undefined,
    place: { path: string[]; region: string | null; city: string | null },
    rating: VisibleAggregate,
  ): SearchDocument {
    return {
      id: row.id,
      entityType: 'product',
      searchable: true,

      slug: row.slug,
      name: row.name,
      description: row.description,
      // The business's name, so "coffee at Blue Bottle" finds the product as
      // well as the shop — the one cross-entity word a product search needs.
      keywords: [business.name],
      tags: row.tags,

      categoryIds: category === undefined ? [] : [category.id],
      categorySlugs: category === undefined ? [] : [category.slug],
      categoryLabels: category === undefined ? [] : [category.name],
      topicIds: [],

      location:
        coordinates === null ? null : { lat: coordinates.latitude, lon: coordinates.longitude },
      locationId: business.locationId,
      locationPath: place.path,
      region: place.region,
      city: place.city,

      imageIds: row.images,
      badges: [],
      highlights: [],

      // `REV-1`'s aggregate, threshold already applied — as on a listing.
      rating: rating.rating,
      reviewCount: rating.reviewCount,

      // A product answers no taxonomy attributes: `TAX-3`'s families describe a
      // *place* — amenities, parking, accessibility — and `business_attribute_
      // values` is keyed by business. The buckets are present and empty so the
      // document shape is uniform and a filter simply matches nothing.
      attributes: { bool: {}, terms: {}, number: {} },

      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),

      businessId: row.businessId,
      businessName: business.name,
      // `bigint` reaches the driver as a string, which is what stops a large
      // JPY price silently losing precision. The index wants a number, and the
      // conversion happens once, here.
      priceMinor: row.priceMinor === null ? null : Number(row.priceMinor),
      currency: row.currency,
      stockStatus: row.stockStatus,
      featured: row.featured,
    };
  }

  private async categoryLookup(ids: readonly string[]): Promise<Map<string, Category>> {
    const unique = [...new Set(ids)];
    const found = await Promise.all(
      unique.map(async (id) => {
        try {
          return await this.categories.get(id);
        } catch {
          return undefined;
        }
      }),
    );

    return new Map(
      found
        .filter((category): category is Category => category !== undefined)
        .map((category) => [category.id, category]),
    );
  }

  private async placeLookup(
    locationIds: readonly (string | null)[],
  ): Promise<Map<string, { path: string[]; region: string | null; city: string | null }>> {
    const unique = [...new Set(locationIds.filter((id): id is string => id !== null))];
    const entries = await Promise.all(
      unique.map(
        async (
          id,
        ): Promise<[string, { path: string[]; region: string | null; city: string | null }]> => {
          try {
            const path = await this.locations.ancestors(id);
            return [
              id,
              {
                path: path.map((node) => node.id),
                region: path.find((node) => node.kind === 'country')?.code ?? null,
                city: path.find((node) => node.kind === 'city')?.name ?? null,
              },
            ];
          } catch {
            return [id, { path: [id], region: null, city: null }];
          }
        },
      ),
    );

    return new Map(entries);
  }
}
