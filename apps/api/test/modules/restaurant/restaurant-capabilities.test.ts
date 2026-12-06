/**
 * Who may take a booking, and what a refusal becomes on the wire (P81a).
 *
 * `RestaurantCapabilities` is the one place the Restaurant Suite asks `can()`,
 * and every one of its answers **fails closed**: a flag it cannot evaluate is
 * off, an unpublished or unclaimed listing takes nothing, and a resolver that
 * throws is a denial — the pipeline's own posture, and the only safe one for a
 * question whose "yes" seats strangers in somebody's dining room. Every other
 * test in this folder fakes it, so this is where it is exercised for real.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  RESERVATION_PERMISSION,
  RestaurantCapabilities,
} from '../../../src/modules/restaurant/restaurant-capabilities.service.js';
import {
  RestaurantRejectedError,
  answer,
  mapRestaurantError,
  parse,
} from '../../../src/modules/restaurant/restaurant.errors.js';
import { BUSINESS, GUEST, OWNER } from './support/restaurant-suite-harness.js';

const FACTS = {
  businessId: BUSINESS,
  name: 'The Old Hall',
  published: true,
  ownerUserId: OWNER,
  categoryIds: ['restaurants'],
  coordinates: null,
  country: 'GB',
  timezone: 'Europe/London',
};

function capabilities(overrides: Record<string, unknown> = {}) {
  const providers = { describe: vi.fn(async () => new Map([[BUSINESS, FACTS]])) };
  const resolver = {
    can: vi.fn(async (_context: Record<string, unknown>, _key: string, _options: unknown) => ({
      allowed: true,
    })),
  };
  const rbac = { rolesOf: vi.fn(async () => ['business_owner']), can: vi.fn(async () => true) };
  const flags = { isOn: vi.fn(async () => true) };
  Object.assign(resolver, overrides['resolver'] ?? {});
  Object.assign(flags, overrides['flags'] ?? {});
  Object.assign(rbac, overrides['rbac'] ?? {});
  return {
    service: new RestaurantCapabilities(
      providers as never,
      resolver as never,
      rbac as never,
      flags as never,
    ),
    providers,
    resolver,
    rbac,
    flags,
  };
}

describe('the flag', () => {
  it('is asked with the caller’s context, and is off when it cannot be evaluated', async () => {
    const on = capabilities();
    await expect(on.service.flagOn({ country: 'GB' })).resolves.toBe(true);
    expect(on.flags.isOn).toHaveBeenCalledWith('restaurant', { country: 'GB' });

    const broken = capabilities({
      flags: {
        isOn: vi.fn(async () => {
          throw new Error('redis down');
        }),
      },
    });
    await expect(broken.service.flagOn({})).resolves.toBe(false);
  });
});

describe('`can()` of the business, at the act', () => {
  it('asks on the owner’s business plan with the listing’s categories and country', async () => {
    const { service, resolver } = capabilities();
    await expect(service.allows(FACTS, 'reservations')).resolves.toBe(true);
    expect(resolver.can).toHaveBeenCalledWith(
      {
        userId: OWNER,
        audience: 'business',
        roles: ['business_owner'],
        categoryIds: ['restaurants'],
        country: 'GB',
      },
      'reservations',
      { consume: false },
    );
  });

  it('leaves the country out when the listing has none', async () => {
    const { service, resolver } = capabilities();
    await service.allows({ ...FACTS, country: null }, 'kiosk');
    const [context] = resolver.can.mock.calls[0] ?? [];
    expect(context).not.toHaveProperty('country');
  });

  it.each([
    ['there is no listing', undefined],
    ['the listing is not published', { ...FACTS, published: false }],
    ['the listing is unclaimed', { ...FACTS, ownerUserId: null }],
  ])('refuses when %s', async (_case, facts) => {
    const { service, resolver } = capabilities();
    await expect(service.allows(facts as never, 'reservations')).resolves.toBe(false);
    expect(resolver.can).not.toHaveBeenCalled();
  });

  it('treats a refused decision, and a resolver that throws, as no', async () => {
    const refused = capabilities({ resolver: { can: vi.fn(async () => ({ allowed: false })) } });
    await expect(refused.service.allows(FACTS, 'reservations')).resolves.toBe(false);

    const broken = capabilities({
      resolver: {
        can: vi.fn(async () => {
          throw new Error('entitlement cache down');
        }),
      },
    });
    await expect(broken.service.allows(FACTS, 'kiosk')).resolves.toBe(false);
  });

  it('describes a page of listings in one call, and nothing for an empty page', async () => {
    const { service, providers } = capabilities();
    await expect(service.describe([])).resolves.toEqual(new Map());
    expect(providers.describe).not.toHaveBeenCalled();
    await expect(service.describe([BUSINESS])).resolves.toEqual(new Map([[BUSINESS, FACTS]]));
    await expect(service.facts(BUSINESS)).resolves.toEqual(FACTS);
  });
});

describe('a listing still waiting for review (TASK-268)', () => {
  const pending = { ...FACTS, published: false, pendingReview: true };
  const withFacts = (facts: Record<string, unknown>) => {
    const built = capabilities();
    built.providers.describe.mockResolvedValue(new Map([[BUSINESS, facts as typeof FACTS]]));
    return built;
  };

  it('lets its owner set up the Guest Manager and Menu Vision, on the owner’s plan', async () => {
    const { service, resolver } = withFacts(pending);
    await expect(service.assertGuestManager(BUSINESS, { setup: true })).resolves.toBeUndefined();
    await expect(service.assertMenuVision(BUSINESS)).resolves.toMatchObject({
      businessId: BUSINESS,
    });
    expect(resolver.can).toHaveBeenCalledTimes(2);
  });

  it('refuses what reaches a guest as not live yet, not as a plan', async () => {
    const { service, resolver } = withFacts(pending);
    await expect(service.assertGuestManager(BUSINESS)).rejects.toMatchObject({
      reason: 'not_live',
    });
    expect(resolver.can).not.toHaveBeenCalled();
    expect(mapRestaurantError(new RestaurantRejectedError('not_live', 'x'))).toMatchObject({
      status: 409,
    });
  });

  it('still refuses setup on a listing that is neither live nor waiting (suspended, rejected)', async () => {
    const { service } = withFacts({ ...FACTS, published: false, pendingReview: false });
    await expect(service.assertGuestManager(BUSINESS, { setup: true })).rejects.toMatchObject({
      reason: 'not_eligible',
    });
    await expect(service.assertMenuVision(BUSINESS)).rejects.toMatchObject({
      reason: 'not_eligible',
    });
  });

  it('never takes a booking while waiting: `allows` without setup is no', async () => {
    const { service } = withFacts(pending);
    await expect(service.allows(pending, 'reservations')).resolves.toBe(false);
  });
});

describe('who runs the book', () => {
  it('asks RBAC for the reservation permission at the business', async () => {
    const { service, rbac } = capabilities();
    await expect(service.worksBook(GUEST, BUSINESS, false)).resolves.toBe(true);
    expect(rbac.can).toHaveBeenCalledWith(GUEST, RESERVATION_PERMISSION, BUSINESS);
  });

  it('takes the caller’s failure direction when RBAC cannot answer', async () => {
    const broken = capabilities({
      rbac: {
        can: vi.fn(async () => {
          throw new Error('rbac down');
        }),
      },
    });
    // Refusing a guest's own restaurant fails toward "yes"; nothing else asks it.
    await expect(broken.service.worksBook(GUEST, BUSINESS, true)).resolves.toBe(true);
    await expect(broken.service.worksBook(GUEST, BUSINESS, false)).resolves.toBe(false);
  });
});

describe('a refusal on the wire', () => {
  it.each([
    ['not_found', 404],
    ['link_inactive', 404],
    ['disabled', 403],
    ['not_accepting', 403],
    ['not_eligible', 403],
    ['own_business', 403],
    ['waitlist_closed', 403],
    ['invalid', 400],
    ['slot_refused', 400],
    ['card_required', 400],
    ['unknown_card', 400],
    ['unconfigured', 503],
    ['no_timezone', 503],
    ['hold_expired', 409],
    ['too_many_holds', 409],
    ['invalid_transition', 409],
    ['already_waiting', 409],
    ['nobody_waiting', 409],
  ] as const)('maps %s to %i', (reason, status) => {
    const mapped = mapRestaurantError(
      new RestaurantRejectedError(reason, 'because', { field: 'startsAt' }),
    );
    expect(mapped).toMatchObject({ status });
    expect((mapped as { getResponse(): unknown }).getResponse()).toMatchObject({
      reason,
      message: 'because',
      field: 'startsAt',
    });
  });

  it('lets anything that is not a refusal through untouched', async () => {
    const boom = new TypeError('a real bug');
    expect(mapRestaurantError(boom)).toBe(boom);
    await expect(
      answer(() => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    await expect(answer(async () => 'fine')).resolves.toBe('fine');
  });

  it('turns a schema’s first issue into a field error', async () => {
    const { z } = await import('zod');
    const schema = z.object({ partySize: z.int().min(1) }).strict();
    try {
      parse(schema, { partySize: 0 });
      expect.unreachable('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(RestaurantRejectedError);
      expect((error as RestaurantRejectedError).details).toMatchObject({ field: 'partySize' });
    }
    expect(parse(schema, { partySize: 2 })).toEqual({ partySize: 2 });
  });
});
