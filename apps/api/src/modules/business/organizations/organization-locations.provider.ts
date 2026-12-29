/**
 * The business module's answer to {@link ORGANIZATION_LOCATIONS} (P101b ·
 * `ADS-3`; ADR-142). Reads its own tables through `OrganizationStore` and the
 * listing names through `BusinessStore`.
 */

import { Injectable } from '@nestjs/common';

import { BusinessStore } from '../business.store.js';
import type {
  OrganizationFacts,
  OrganizationLocationDays,
  OrganizationLocationFacts,
  OrganizationLocationGroupFacts,
  OrganizationLocationsPort,
} from './organization-locations.port.js';
import { OrganizationStore } from './organization.store.js';

@Injectable()
export class OrganizationLocationsProvider implements OrganizationLocationsPort {
  constructor(
    private readonly store: OrganizationStore,
    private readonly businesses: BusinessStore,
  ) {}

  async organizationOf(organizationId: string): Promise<OrganizationFacts | null> {
    const row = await this.store.findById(organizationId);
    if (row === undefined) return null;
    return { id: row.id, name: row.name, status: row.status, ownerUserId: row.ownerUserId };
  }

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
      phone: listings.get(row.businessId)?.row.phone ?? null,
    }));
  }

  async organizationsOfBusinessesDuring(
    from: Date,
    until: Date,
  ): Promise<ReadonlyMap<string, string>> {
    return this.store.organizationsOfBusinessesDuring(from, until);
  }

  async locationDaysOf(
    organizationId: string,
    from: Date,
    until: Date,
  ): Promise<readonly OrganizationLocationDays[]> {
    const rows = await this.store.locationDaysOf(organizationId, from, until);
    const days = new Map<string, string[]>();
    for (const row of rows) {
      const list = days.get(row.businessId) ?? [];
      list.push(row.day);
      days.set(row.businessId, list);
    }
    const listings = await this.businesses.findManyWithPins([...days.keys()]);
    return [...days].map(([businessId, list]) => ({
      businessId,
      name: listings.get(businessId)?.row.name ?? null,
      days: list,
    }));
  }

  async locationGroupsOf(
    organizationId: string,
  ): Promise<readonly OrganizationLocationGroupFacts[]> {
    const [groups, members] = await Promise.all([
      this.store.groupsOf(organizationId),
      this.store.groupMembersOf(organizationId),
    ]);
    return groups.map((group) => ({
      id: group.id,
      name: group.name,
      businessIds: members
        .filter((member) => member.groupId === group.id)
        .map((member) => member.businessId),
    }));
  }
}
