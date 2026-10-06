/**
 * The phone reads a listing as the API **publishes** it (P89 · TASK-089b).
 *
 * The body below is what `GET /businesses/:slug` answered on a running
 * `api-core` for a minimal published listing. The phone had parsed it with the
 * stored-row schema (`BusinessSchema`, which has `categories` join rows) and so
 * refused every listing — a red "request could not be completed" that only a
 * device run showed, because no unit test fed the screen a real response.
 */

import { BusinessSchema } from '@jeiger/contracts';

import { ListingSchema } from '@/lib/api/discovery';

const PUBLISHED = {
  id: 'af18f1ee-cbf7-455e-a9f8-283c356a5286',
  slug: 'p89probe-x',
  name: 'p89probe Cafe',
  description: null,
  specialties: [],
  history: null,
  meetTheOwner: null,
  address: null,
  coordinates: null,
  locationId: null,
  phone: '+442079460000',
  website: 'https://example.test',
  email: null,
  priceLevel: null,
  yearsInBusiness: null,
  categoryIds: [],
  primaryCategoryId: null,
  attributes: [],
  highlights: [],
  venueCapable: false,
  venueCapacity: null,
  venuePricing: null,
  venueAvailability: null,
  venueBookable: false,
  status: 'published',
  ownerUserId: null,
  claimedAt: null,
  verifiedAt: null,
  licenseVerifiedAt: null,
  upgrades: {
    branding: false,
    highlights: false,
    verifiedLicense: false,
    portfolio: false,
  },
  logoMediaId: null,
  cta: null,
  slideshowMediaIds: [],
  badges: ['hot_and_new'],
  // TASK-106o's additions to the projection, which the phone reads since TASK-106h.
  certifiedPrograms: [],
  region: 'GB',
  digest: null,
  openState: {
    state: 'closed',
  },
  timezone: 'Europe/London',
  createdAt: '2026-09-25T19:30:15.912Z',
  updatedAt: '2026-09-25T19:30:15.912Z',
} as const;

describe('the listing a phone reads', () => {
  it('parses the public projection', () => {
    const parsed = ListingSchema.safeParse(PUBLISHED);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.primaryCategoryId).toBeNull();
  });

  it('is not the stored row, which is why the row schema refused it', () => {
    expect(BusinessSchema.loose().safeParse(PUBLISHED).success).toBe(false);
  });
});
