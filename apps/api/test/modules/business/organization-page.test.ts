/**
 * An organization's public page (TASK-336 · `ADS-5`, PRD §12 q973): what a
 * visitor is shown, and what they are not.
 */

import { OrganizationPageSchema } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { OrganizationPageController } from '../../../src/modules/business/organizations/organization-page.controller.js';
import { OrganizationPageService } from '../../../src/modules/business/organizations/organization-page.service.js';

const ORG = '10c10c10-0000-4000-8000-000000000001';
const id = (n: number) => `10c10c10-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Listing {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly latitude: number | null;
}

function service(
  organization: { status: string } | undefined,
  listings: readonly Listing[],
  locationIds = listings.map((listing) => listing.id),
) {
  return new OrganizationPageService(
    {
      findById: async (organizationId: string) =>
        organizationId === ORG && organization !== undefined
          ? { id: ORG, name: 'Brand', description: 'Coffee, everywhere.', ...organization }
          : undefined,
      // Active location rows only, as the store's second argument asks.
      locationsOf: async () => locationIds.map((businessId) => ({ businessId, storeCode: 'S-1' })),
      activeOrganizationOfBusiness: async (businessId: string) =>
        locationIds.includes(businessId) ? ORG : null,
    } as never,
    {
      findManyWithPins: async (ids: readonly string[]) =>
        new Map(
          listings
            .filter((listing) => ids.includes(listing.id))
            .map((listing) => [
              listing.id,
              {
                row: {
                  id: listing.id,
                  name: listing.name,
                  slug: listing.name.toLowerCase(),
                  status: listing.status,
                  address: { line1: '1 Main St', locality: listing.name, country: 'US' },
                },
                coordinates:
                  listing.latitude === null ? null : { latitude: listing.latitude, longitude: 0 },
              },
            ]),
        ),
    } as never,
  );
}

const LISTINGS: Listing[] = [
  { id: id(11), name: 'Uptown', status: 'published', latitude: 2 },
  { id: id(12), name: 'Airport', status: 'published', latitude: 0.1 },
  { id: id(13), name: 'Draft', status: 'draft', latitude: 0 },
];

describe('the public page', () => {
  it('lists the live locations nearest first, each linking its listing', async () => {
    const page = await service({ status: 'active' }, LISTINGS).pageOf(ORG, {
      latitude: 0,
      longitude: 0,
    });
    expect(OrganizationPageSchema.safeParse(page).success).toBe(true);
    expect(page).toMatchObject({ id: ORG, name: 'Brand', locationCount: 2 });
    expect(page?.locations.map((location) => [location.name, location.slug])).toEqual([
      ['Airport', 'airport'],
      ['Uptown', 'uptown'],
    ]);
    expect(page?.locations[0]?.addressLine).toBe('1 Main St, Airport');
    expect(page?.locations[0]?.distanceMetres).toBeGreaterThan(0);
  });

  it('lists them by name when no point is given', async () => {
    const page = await service({ status: 'active' }, LISTINGS).pageOf(ORG, null);
    expect(page?.locations.map((location) => location.name)).toEqual(['Airport', 'Uptown']);
    expect(page?.locations.every((location) => location.distanceMetres === null)).toBe(true);
  });

  it('shows nothing the listings do not show the public', async () => {
    const page = await service({ status: 'active' }, LISTINGS).pageOf(ORG, null);
    // No unpublished listing, no listing that is gone, no store code, no owner.
    expect(JSON.stringify(page)).not.toContain('Draft');
    expect(JSON.stringify(page)).not.toContain('S-1');
    const gone = await service({ status: 'active' }, LISTINGS, [id(11), id(99)]).pageOf(ORG, null);
    expect(gone?.locations.map((location) => location.name)).toEqual(['Uptown']);
  });

  it('is nothing for an organization that is not active, or not there', async () => {
    for (const status of ['pending', 'suspended', 'rejected']) {
      // eslint-disable-next-line no-await-in-loop -- three independent reads.
      expect(await service({ status }, LISTINGS).pageOf(ORG, null)).toBeNull();
    }
    expect(await service(undefined, LISTINGS).pageOf(ORG, null)).toBeNull();
  });
});

describe('the route', () => {
  const controller = new OrganizationPageController(service({ status: 'active' }, LISTINGS));

  it('answers the page, reading the point from the query', async () => {
    const page = await controller.page({ organizationId: ORG }, { lat: '0', lng: '0' });
    expect(page.locations[0]?.name).toBe('Airport');
    // A query the pipe built carries its unsent fields as undefined.
    const plain = await controller.page(
      { organizationId: ORG },
      { lat: undefined, lng: undefined },
    );
    expect(plain.locations[0]?.distanceMetres).toBeNull();
  });

  it('is a 404 for an organization that is not live, and a 400 for half a point', async () => {
    await expect(controller.page({ organizationId: id(404) }, {})).rejects.toMatchObject({
      status: 404,
    });
    await expect(controller.page({ organizationId: ORG }, { lat: '10' })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('the brand a listing links to', () => {
  it('is its organization, when the brand lists more than this one shop', async () => {
    expect(await service({ status: 'active' }, LISTINGS).ofListing(id(11))).toEqual({
      id: ORG,
      name: 'Brand',
      locationCount: 2,
    });
  });

  it('is nothing for a brand of one, a listing that is not live, or no brand at all', async () => {
    const one = service({ status: 'active' }, LISTINGS.slice(0, 1));
    expect(await one.ofListing(id(11))).toBeNull();
    // The draft listing is a location row, but not one the page shows.
    expect(await service({ status: 'active' }, LISTINGS).ofListing(id(13))).toBeNull();
    expect(await service({ status: 'active' }, LISTINGS).ofListing(id(77))).toBeNull();
    expect(await service({ status: 'suspended' }, LISTINGS).ofListing(id(11))).toBeNull();
  });
});
