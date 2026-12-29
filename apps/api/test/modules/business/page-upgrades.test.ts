/**
 * **TASK-082a acceptance 1: the entitlement toggles the logo and the CTA.**
 *
 * Two halves, asserted separately because they fail differently:
 *
 *  1. `PageUpgradesService` asks `can()` on the **owner's** plan, with the
 *     listing's categories as step 3's input and its country as step 2's — and
 *     answers "nothing" for an unclaimed listing and for a resolver that threw.
 *  2. `BusinessesController.project()` renders `logoMediaId`, `cta` and
 *     `slideshowMediaIds` **only while `branding` holds**, and leaves the rows
 *     alone — so a plan that lapses and is bought again does not cost the
 *     business its logo.
 *
 * Unit rather than integration on purpose: neither half is about a lock or a
 * constraint. What they are about is which question is asked, on whose behalf,
 * and what a page draws with the answer.
 */

import { describe, expect, it, vi } from 'vitest';

import { BusinessesController } from '../../../src/modules/business/businesses.controller.js';
import type { BusinessRow } from '../../../src/modules/business/entities/business.entity.js';
import type { EntitlementContext } from '../../../src/modules/entitlement/can/entitlement-context.js';
import { PageUpgradesService } from '../../../src/modules/business/page/page-upgrades.service.js';

/** A signed-out request: the public routes read `request.user` (TASK-266). */
const ANON = {} as never;

const OWNER = 'aaaaaaaa-0000-4000-8000-00000000000a';
const BUSINESS = 'bbbbbbbb-0000-4000-8000-00000000000b';
const LOGO = 'mmmmmmmm-0000-4000-8000-00000000000a';
const SLIDE = 'mmmmmmmm-0000-4000-8000-00000000000b';

function row(overrides: Partial<BusinessRow> = {}): BusinessRow {
  return {
    id: BUSINESS,
    slug: 'joes-bakery',
    name: "Joe's Bakery",
    description: null,
    specialties: [],
    history: null,
    meetTheOwner: null,
    address: null,
    locationId: 'llllllll-0000-4000-8000-00000000000a',
    phone: '+442079460000',
    website: null,
    email: null,
    priceLevel: null,
    yearsInBusiness: null,
    highlights: [],
    hours: {},
    timezone: 'Europe/London',
    holidayTemplateId: null,
    venueCapable: false,
    venueCapacity: null,
    venuePricing: null,
    venueAvailability: null,
    status: 'published',
    ownerUserId: OWNER,
    claimedAt: new Date('2026-01-01T00:00:00Z'),
    verifiedAt: null,
    licenseVerifiedAt: null,
    logoMediaId: LOGO,
    cta: { action: 'call', label: 'Ring the kitchen' },
    slideshowMediaIds: [SLIDE],
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  } as BusinessRow;
}

/** A resolver that allows exactly the keys it is given. */
function resolverAllowing(...allowed: readonly string[]) {
  return {
    can: vi.fn(
      async (_context: EntitlementContext, key: string, _options?: { consume: boolean }) => ({
        allowed: allowed.includes(key),
      }),
    ),
  };
}

const RBAC = { rolesOf: async () => ['business.owner'] };
const BUSINESSES = {
  categoryIdsOf: async () => ['dddddddd-0000-4000-8000-00000000000a'],
  configContext: async () => ({ region: 'GB' }),
};

function service(resolver: ReturnType<typeof resolverAllowing>): PageUpgradesService {
  return new PageUpgradesService(resolver as never, RBAC as never, BUSINESSES as never);
}

describe('PageUpgradesService — asked on the owner’s plan, never the reader’s', () => {
  it('reports the upgrades the owner’s plan grants', async () => {
    const upgrades = await service(resolverAllowing('branding', 'portfolio')).upgradesFor(row());
    expect(upgrades).toEqual({
      branding: true,
      highlights: false,
      verifiedLicense: false,
      portfolio: true,
    });
  });

  it('asks as the owner, with the listing’s categories and country', async () => {
    const resolver = resolverAllowing('branding');
    await service(resolver).upgradesFor(row());

    const [context] = resolver.can.mock.calls[0] ?? [];
    expect(context).toMatchObject({
      userId: OWNER,
      // Named explicitly, which is what makes this work while `users.user_type`
      // is still `consumer` for every owner (PRD §12 q543).
      audience: 'business',
      roles: ['business.owner'],
      // Step 3's input: `portfolio` is a TAX-4 category-eligibility key.
      categoryIds: ['dddddddd-0000-4000-8000-00000000000a'],
      // Step 2's.
      country: 'GB',
    });
  });

  it('never consumes — a page view is not a use of a quota', async () => {
    const resolver = resolverAllowing('branding');
    await service(resolver).upgradesFor(row());
    for (const call of resolver.can.mock.calls) expect(call[2]).toEqual({ consume: false });
  });

  it('gives an unclaimed listing nothing, and asks nobody about it', async () => {
    const resolver = resolverAllowing('branding', 'highlights', 'portfolio');
    const upgrades = await service(resolver).upgradesFor(row({ ownerUserId: null }));

    expect(upgrades.branding).toBe(false);
    expect(resolver.can).not.toHaveBeenCalled();
  });

  it('reads the licence off the column, not off a plan', async () => {
    const licensed = row({ licenseVerifiedAt: new Date('2026-03-01T00:00:00Z') });
    const upgrades = await service(resolverAllowing()).upgradesFor(licensed);
    expect(upgrades.verifiedLicense).toBe(true);

    // Even unclaimed — the two facts are independent.
    const unclaimed = await service(resolverAllowing()).upgradesFor(
      row({ ownerUserId: null, licenseVerifiedAt: new Date('2026-03-01T00:00:00Z') }),
    );
    expect(unclaimed.verifiedLicense).toBe(true);
  });

  it('renders nothing when the pipeline throws, and does not take the page down', async () => {
    const angry = {
      can: vi.fn(async () => {
        throw new Error('the entitlement cache is unreachable');
      }),
    };
    const upgrades = await service(angry as never).upgradesFor(row());
    expect(upgrades).toEqual({
      branding: false,
      highlights: false,
      verifiedLicense: false,
      portfolio: false,
    });
  });
});

/** The public controller over one listing, with the upgrades already decided. */
function controllerWith(upgrades: Record<string, boolean>, listing = row()): BusinessesController {
  return new BusinessesController(
    {
      getByIdOrSlug: async () => listing,
      aggregate: async () => ({
        coordinates: { latitude: 51.5, longitude: -0.1 },
        categories: [{ categoryId: 'dddddddd-0000-4000-8000-00000000000a', isPrimary: true }],
        attributes: [],
      }),
      configContext: async () => ({ region: 'GB' }),
    } as never,
    { openState: async () => null, timezoneOf: async () => 'Europe/London' } as never,
    { isEligibleVenue: async () => false } as never,
    { badgesOf: async () => [], certifiedProgramsOf: async () => [] } as never,
    { upgradesFor: async () => upgrades } as never,
    { listPublic: async () => ({ items: [], total: 0 }) } as never,
    { listFor: async () => [] } as never,
    // P84b: no digest, which is every listing until `ai_business_digest` is on.
    { digestFor: async () => null } as never,
  );
}

/*
 * TASK-326 · `PAGE-2`. The Enhanced profile: the listing's own page carries no
 * other business's advertising. Asked like every upgrade — on the owner's
 * plans **and the add-ons bought for this listing** (TASK-324).
 */
describe('PageUpgradesService — the Enhanced profile', () => {
  it('answers the right, asked as the owner about this listing', async () => {
    const resolver = resolverAllowing('page.no_competitor_ads');
    expect(await service(resolver).keepsCompetitorsOut(row())).toBe(true);

    const [context, key, options] = resolver.can.mock.calls[0] ?? [];
    expect(key).toBe('page.no_competitor_ads');
    expect(options).toEqual({ consume: false });
    expect(context).toMatchObject({ userId: OWNER, audience: 'business', listingId: row().id });

    expect(await service(resolverAllowing('branding')).keepsCompetitorsOut(row())).toBe(false);
  });

  it('names the listing on every upgrade question, so its own add-ons count on its page', async () => {
    const resolver = resolverAllowing('branding');
    await service(resolver).upgradesFor(row());
    for (const [context] of resolver.can.mock.calls) {
      expect(context.listingId).toBe(row().id);
    }
  });

  it('gives an unclaimed listing nothing, and asks nobody', async () => {
    const resolver = resolverAllowing('page.no_competitor_ads');
    expect(await service(resolver).keepsCompetitorsOut(row({ ownerUserId: null }))).toBe(false);
    expect(resolver.can).not.toHaveBeenCalled();
  });

  it('throws when it cannot be answered — the ad server then serves nothing', async () => {
    const angry = {
      can: vi.fn(async () => {
        throw new Error('redis is down');
      }),
    };
    await expect(service(angry as never).keepsCompetitorsOut(row())).rejects.toThrow(
      'redis is down',
    );
  });
});

describe('the public projection — what `branding` actually toggles', () => {
  const GRANTED = {
    branding: true,
    highlights: false,
    verifiedLicense: false,
    portfolio: false,
  };
  const WITHHELD = { ...GRANTED, branding: false };

  it('draws the logo, the custom CTA and the slideshow when `branding` is granted', async () => {
    const page = await controllerWith(GRANTED).get(ANON, { idOrSlug: 'joes-bakery' } as never);

    expect(page.upgrades.branding).toBe(true);
    expect(page.logoMediaId).toBe(LOGO);
    expect(page.cta).toEqual({ action: 'call', label: 'Ring the kitchen' });
    expect(page.slideshowMediaIds).toEqual([SLIDE]);
  });

  it('draws none of them when it is not — the acceptance, stated plainly', async () => {
    const page = await controllerWith(WITHHELD).get(ANON, { idOrSlug: 'joes-bakery' } as never);

    expect(page.upgrades.branding).toBe(false);
    expect(page.logoMediaId).toBeNull();
    expect(page.cta).toBeNull();
    expect(page.slideshowMediaIds).toEqual([]);
  });

  it('keeps the row, so buying the plan again brings the logo back', async () => {
    const listing = row();
    await controllerWith(WITHHELD, listing).get(ANON, { idOrSlug: 'joes-bakery' } as never);

    // Nothing was cleared on the way past.
    expect(listing.logoMediaId).toBe(LOGO);
    expect(listing.cta).not.toBeNull();

    const again = await controllerWith(GRANTED, listing).get(ANON, {
      idOrSlug: 'joes-bakery',
    } as never);
    expect(again.logoMediaId).toBe(LOGO);
  });

  it('never leaks the owner onto a public page, upgrades or not', async () => {
    const page = await controllerWith(GRANTED).get(ANON, { idOrSlug: 'joes-bakery' } as never);
    expect(page.ownerUserId).toBeNull();
  });
});
