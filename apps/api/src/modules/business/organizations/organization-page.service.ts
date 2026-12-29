/**
 * An organization's public page (TASK-336 · `ADS-5`, PRD §12 q973).
 *
 * Read by anybody, so it answers only what the listings already show the
 * public: an **active** organization, and its **active** locations whose
 * listing is **published**. Anything else — a pending or suspended
 * organization, an unknown id — is the same 404, so the route cannot be used
 * to learn that an organization exists before it is approved.
 */

import { Injectable } from '@nestjs/common';
import {
  ORGANIZATION_PAGE_LOCATIONS_MAX,
  addressLineOf,
  orderOrganizationLocations,
  type ListingOrganization,
  type OrganizationPage,
} from '@jeiger/contracts';

import { BusinessStore } from '../business.store.js';
import { OrganizationStore } from './organization.store.js';

@Injectable()
export class OrganizationPageService {
  constructor(
    private readonly organizations: OrganizationStore,
    private readonly businesses: BusinessStore,
  ) {}

  /** The page, or `null` for anything that is not an active organization. */
  async pageOf(
    organizationId: string,
    origin: { readonly latitude: number; readonly longitude: number } | null,
  ): Promise<OrganizationPage | null> {
    const organization = await this.organizations.findById(organizationId);
    if (organization === undefined || organization.status !== 'active') return null;

    const rows = await this.organizations.locationsOf(organizationId, true);
    const listings = await this.businesses.findManyWithPins(rows.map((row) => row.businessId));
    const live = rows.flatMap((row) => {
      const listing = listings.get(row.businessId);
      if (listing === undefined || listing.row.status !== 'published') return [];
      return [
        {
          businessId: row.businessId,
          name: listing.row.name,
          slug: listing.row.slug,
          addressLine: addressLineOf(listing.row.address),
          coordinates:
            listing.coordinates === null
              ? null
              : {
                  latitude: listing.coordinates.latitude,
                  longitude: listing.coordinates.longitude,
                },
        },
      ];
    });

    return {
      id: organization.id,
      name: organization.name,
      description: organization.description,
      locationCount: live.length,
      // Ordered first, then cut: with a point, the ones kept are the nearest.
      locations: orderOrganizationLocations(live, origin).slice(0, ORGANIZATION_PAGE_LOCATIONS_MAX),
    };
  }

  /**
   * The brand a listing's page may link to: its active organization, when the
   * brand's page would list **more than this one** shop. A brand of one is not
   * a locator, and `null` keeps the link off the listing.
   */
  async ofListing(businessId: string): Promise<ListingOrganization | null> {
    const organizationId = await this.organizations.activeOrganizationOfBusiness(businessId);
    if (organizationId === null) return null;
    const page = await this.pageOf(organizationId, null);
    if (page === null || page.locationCount < 2) return null;
    // Only when this listing is itself one of the live ones.
    if (!page.locations.some((location) => location.businessId === businessId)) return null;
    return { id: page.id, name: page.name, locationCount: page.locationCount };
  }
}
