/**
 * A brand's public page (TASK-336 · `ADS-5`, PRD §12 q973): an organization's
 * live locations, nearest first when a point is given.
 *
 * Both reads are public. The page itself is `null` for the API's 404 and 400
 * — an organization that is not live and an id somebody mistyped are "not
 * found" either way — and throws for anything else, so a failed network is
 * not drawn as a brand that does not exist. The link on a listing is one line
 * of a screen, so every failure there is "no link".
 */

import {
  ListingOrganizationSchema,
  OrganizationPageSchema,
  type ListingOrganization,
  type OrganizationPage,
} from '@jeiger/contracts';

import { ApiError, api, query } from './client';

export interface BrandOrigin {
  readonly latitude: number;
  readonly longitude: number;
}

export async function organizationPage(
  organizationId: string,
  origin: BrandOrigin | null,
): Promise<OrganizationPage | null> {
  const point = origin === null ? '' : query({ lat: origin.latitude, lng: origin.longitude });
  try {
    return await api(
      { path: `/organization-pages/${encodeURIComponent(organizationId)}${point}` },
      // A reader: a field the API adds later must not turn the page into an error.
      OrganizationPageSchema.loose(),
    );
  } catch (caught) {
    if (caught instanceof ApiError && (caught.status === 404 || caught.status === 400)) return null;
    throw caught;
  }
}

/** The brand a listing is one location of, when it has others; `null` otherwise. */
export async function listingOrganization(businessId: string): Promise<ListingOrganization | null> {
  try {
    return await api(
      { path: `/organization-pages/by-listing/${encodeURIComponent(businessId)}` },
      ListingOrganizationSchema.loose(),
    );
  } catch {
    return null;
  }
}
