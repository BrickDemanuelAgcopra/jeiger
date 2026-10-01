/**
 * The business module's answer to {@link ORGANIZATION_LOCATIONS} (P101b ·
 * `ADS-3`; ADR-142). Reads its own tables through `OrganizationStore` and the
 * listing names through `BusinessStore`.
 */

import { Injectable } from '@nestjs/common';

import { BusinessStore } from '../business.store.js';
import type {
  OrganizationLocationFacts,
  OrganizationLocationsPort,
} from './organization-locations.port.js';
import { OrganizationStore } from './organization.store.js';

@Injectable()
export class OrganizationLocationsProvider implements OrganizationLocationsPort {
  constructor(
    private readonly store: OrganizationStore,
    private readonly businesses: BusinessStore,
  ) {}

  async activeOrganizationOf(businessId: string): Promise<string | null> {
    return this.store.activeOrganizationOfBusiness(businessId);
  }

  async activeLocationsOf(organizationId: string): Promise<readonly OrganizationLocationFacts[]> {
    const rows = await this.store.locationsOf(organizationId, true);
    const listings = await this.businesses.findManyWithPins(rows.map((row) => row.businessId));
    return rows.map((row) => ({
      businessId: row.businessId,
      name: listings.get(row.businessId)?.row.name ?? null,
      storeCode: row.storeCode,
    }));
  }

  async organizationsOfBusinessesDuring(
    from: Date,
    until: Date,
  ): Promise<ReadonlyMap<string, string>> {
    return this.store.organizationsOfBusinessesDuring(from, until);
  }
}
