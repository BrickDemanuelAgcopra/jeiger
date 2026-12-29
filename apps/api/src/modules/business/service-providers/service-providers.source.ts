/**
 * The business module's answer to `SERVICE_PROVIDERS` (P80). Two batch reads —
 * the rows with their pins, and their categories — then the country and zone
 * per listing through the services that already resolve them.
 */

import { Injectable } from '@nestjs/common';

import { BusinessStore } from '../business.store.js';
import { HoursService } from '../hours/hours.service.js';
import { BusinessService } from '../listing/business.service.js';
import type {
  NearbyServiceProvider,
  ServiceProviderFacts,
  ServiceProvidersPort,
} from './service-providers.port.js';

@Injectable()
export class ServiceProvidersSource implements ServiceProvidersPort {
  constructor(
    private readonly store: BusinessStore,
    private readonly businesses: BusinessService,
    private readonly hours: HoursService,
  ) {}

  async describe(
    businessIds: readonly string[],
  ): Promise<ReadonlyMap<string, ServiceProviderFacts>> {
    const ids = [...new Set(businessIds)];
    if (ids.length === 0) return new Map();

    const [rows, categories] = await Promise.all([
      this.store.findManyWithPins(ids),
      this.store.categoriesForMany(ids),
    ]);

    const categoryIds = new Map<string, string[]>();
    for (const category of categories) {
      const list = categoryIds.get(category.businessId) ?? [];
      list.push(category.categoryId);
      categoryIds.set(category.businessId, list);
    }

    const facts = await Promise.all(
      [...rows.values()].map(async ({ row, coordinates }): Promise<ServiceProviderFacts> => {
        const [context, timezone] = await Promise.all([
          this.businesses.configContext(row.locationId),
          this.hours.timezoneOf(row),
        ]);
        return {
          businessId: row.id,
          name: row.name,
          published: row.status === 'published',
          pendingReview: row.status === 'pending',
          ownerUserId: row.ownerUserId,
          categoryIds: categoryIds.get(row.id) ?? [],
          coordinates,
          country: context.region ?? null,
          timezone,
        };
      }),
    );
    return new Map(facts.map((fact) => [fact.businessId, fact]));
  }

  async near(input: {
    readonly point: { readonly latitude: number; readonly longitude: number };
    readonly categoryIds: readonly string[];
    readonly radiusKm: number;
    readonly limit: number;
  }): Promise<readonly NearbyServiceProvider[]> {
    return this.store.publishedNear(input);
  }
}
