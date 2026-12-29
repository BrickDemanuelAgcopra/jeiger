/**
 * Whose plans `can()` reads (ADR-176, TASK-198b, PRD §12 q543, q868).
 *
 * A business-audience key on a request about a business resolves steps 4 and 6
 * against the subject's owner with the `business` audience, once
 * `business_plan_holder` is on. Everything else reads the caller, and step 5
 * reads the caller's roles in every case.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import type { EntitlementContext } from '../../../src/modules/entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import {
  FakeFlags,
  FakeGeo,
  FakeMatrix,
  FakeModes,
  FakeQuotas,
  FakeRbac,
  StepLog,
} from './support/fakes.js';

const HOST = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';

/** A restaurant host acting on the owner's listing: a consumer account with a scoped role. */
const ON_THE_FLOOR: EntitlementContext = {
  userId: HOST,
  audience: 'consumer',
  roles: ['business.restaurant_host'],
  country: 'US',
  categoryIds: ['restaurant'],
  planHolder: { userId: OWNER, audience: 'business' },
};

let flags: FakeFlags;
let matrix: FakeMatrix;
let rbac: FakeRbac;
let quotas: FakeQuotas;
let resolver: EntitlementResolver;

beforeEach(() => {
  const log = new StepLog();
  flags = new FakeFlags(log);
  matrix = new FakeMatrix(log);
  rbac = new FakeRbac(log);
  quotas = new FakeQuotas(log);
  resolver = new EntitlementResolver(
    flags as never,
    new FakeGeo(log) as never,
    new FakeModes(log) as never,
    matrix as never,
    rbac as never,
    quotas as never,
  );
  flags.planHolderOn = true;
});

describe('the plan holder (ADR-176)', () => {
  it('reads the caller when no subject guard wrote a holder', async () => {
    const { planHolder: _unused, ...plain } = ON_THE_FLOOR;
    await resolver.can(plain, 'reservations');

    expect(matrix.resolvedFor).toEqual([{ userId: HOST, audience: 'consumer' }]);
    // Not even the switch is read for a request about no business.
    expect(flags.switchesAsked).toEqual([]);
  });

  it('reads (owner, business) for a business key on a business route', async () => {
    const decision = await resolver.can(ON_THE_FLOOR, 'reservations');

    expect(decision.allowed).toBe(true);
    expect(matrix.resolvedFor).toEqual([{ userId: OWNER, audience: 'business' }]);
  });

  it('reads the listing’s own add-ons beside its owner’s plans (TASK-324)', async () => {
    const SHOP = '55555555-5555-4555-8555-555555555555';
    await resolver.can(
      { ...ON_THE_FLOOR, planHolder: { userId: OWNER, audience: 'business', businessId: SHOP } },
      'reservations',
    );
    expect(matrix.listingsAsked).toEqual([SHOP]);

    // A consumer key on the same route is the caller's, and names no listing.
    await resolver.can(
      { ...ON_THE_FLOOR, planHolder: { userId: OWNER, audience: 'business', businessId: SHOP } },
      'gift.send',
    );
    expect(matrix.listingsAsked).toEqual([SHOP, undefined]);
  });

  it('reads a listing a server-side question about its owner named, switch or no switch (TASK-326)', async () => {
    flags.planHolderOn = false;
    const { planHolder: _unused, ...plain } = ON_THE_FLOOR;
    await resolver.can(
      { ...plain, userId: OWNER, audience: 'business', listingId: 'shop' },
      'reservations',
    );
    expect(matrix.resolvedFor).toEqual([{ userId: OWNER, audience: 'business' }]);
    expect(matrix.listingsAsked).toEqual(['shop']);
  });

  it('names no listing while the plan-holder switch is off', async () => {
    flags.planHolderOn = false;
    await resolver.can(
      { ...ON_THE_FLOOR, planHolder: { userId: OWNER, audience: 'business', businessId: 'shop' } },
      'reservations',
    );
    expect(matrix.listingsAsked).toEqual([undefined]);
  });

  it('offers the upgrade path the business audience resolved', async () => {
    matrix.resolution = {
      granted: false,
      limit: null,
      period: null,
      planIds: [],
      upgradePath: 'business-pro',
    };

    const decision = await resolver.can(ON_THE_FLOOR, 'reservations');

    expect(decision).toEqual({ allowed: false, reason: 'plan', upgradePath: 'business-pro' });
    expect(matrix.resolvedFor).toEqual([{ userId: OWNER, audience: 'business' }]);
  });

  it('keeps a consumer key on a business route as the caller’s', async () => {
    await resolver.can(ON_THE_FLOOR, 'gift.send');

    expect(matrix.resolvedFor).toEqual([{ userId: HOST, audience: 'consumer' }]);
  });

  it('refuses an ownerless listing at plan, without reading anybody’s plans', async () => {
    const decision = await resolver.can(
      { ...ON_THE_FLOOR, planHolder: { userId: null, audience: 'business' } },
      'reservations',
    );

    expect(decision).toEqual({ allowed: false, reason: 'plan' });
    expect(matrix.resolvedFor).toEqual([]);
  });

  it('reads the caller in every case while the switch is off', async () => {
    flags.planHolderOn = false;

    await resolver.can(ON_THE_FLOOR, 'reservations');
    await resolver.can(
      { ...ON_THE_FLOOR, planHolder: { userId: null, audience: 'business' } },
      'kiosk',
    );

    expect(matrix.resolvedFor).toEqual([
      { userId: HOST, audience: 'consumer' },
      { userId: HOST, audience: 'consumer' },
    ]);
  });

  it('reads the caller when the switch cannot be read: the behaviour before it', async () => {
    flags.planHolderThrows = true;

    await resolver.can(ON_THE_FLOOR, 'reservations');

    expect(matrix.resolvedFor).toEqual([{ userId: HOST, audience: 'consumer' }]);
  });

  it('hands step 5 the caller’s roles in every case', async () => {
    await resolver.can(ON_THE_FLOOR, 'reservations');
    flags.planHolderOn = false;
    await resolver.can(ON_THE_FLOOR, 'reservations');

    expect(rbac.rolesAsked).toEqual([['business.restaurant_host'], ['business.restaurant_host']]);
  });

  it('counts a business quota against the holder (step 6)', async () => {
    matrix.resolution = { granted: true, limit: 1000, period: 'monthly', planIds: ['biz'] };

    await resolver.can(ON_THE_FLOOR, 'api.access', { consume: true });

    expect(quotas.consumed[0]?.userId).toBe(OWNER);
  });

  it('still refuses an anonymous caller at plan, holder or not', async () => {
    const decision = await resolver.can(
      { planHolder: { userId: OWNER, audience: 'business' }, categoryIds: [] },
      'reservations',
    );

    expect(decision).toEqual({ allowed: false, reason: 'plan' });
    expect(matrix.resolvedFor).toEqual([]);
  });

  it('never reads a business holder for an organizer-only key', async () => {
    await resolver.can(ON_THE_FLOOR, 'sponsors');

    expect(matrix.resolvedFor).toEqual([{ userId: HOST, audience: 'consumer' }]);
    expect(flags.switchesAsked).toEqual([]);
  });

  it('usesPlanHolder answers what RequiresGuard needs to order the role check', async () => {
    expect(await resolver.usesPlanHolder(ON_THE_FLOOR, 'reservations')).toBe(true);
    expect(await resolver.usesPlanHolder(ON_THE_FLOOR, 'gift.send')).toBe(false);
    flags.planHolderOn = false;
    expect(await resolver.usesPlanHolder(ON_THE_FLOOR, 'reservations')).toBe(false);
  });
});

/**
 * ADR-177, TASK-217: a group's Primary Organizer or a network's founder, with
 * the `organizer` audience and a switch of its own.
 */
describe('the organizer holder (ADR-177)', () => {
  const PRIMARY = '33333333-3333-4333-8333-333333333333';
  /** A Co-organizer with no plan of their own, editing the group. */
  const CO_ORGANIZER: EntitlementContext = {
    userId: HOST,
    audience: 'consumer',
    roles: ['group.co_organizer'],
    country: 'US',
    planHolder: { userId: PRIMARY, audience: 'organizer' },
  };

  beforeEach(() => {
    flags.planHolderOn = false;
    flags.organizerPlanHolderOn = true;
  });

  it('reads (Primary Organizer, organizer) for an organizer-only key', async () => {
    const decision = await resolver.can(CO_ORGANIZER, 'sponsors');

    expect(decision.allowed).toBe(true);
    expect(matrix.resolvedFor).toEqual([{ userId: PRIMARY, audience: 'organizer' }]);
    expect(flags.switchesAsked).toEqual(['organizer_plan_holder']);
  });

  it('reads the holder for a key sold to both business and organizer plans', async () => {
    await resolver.can(CO_ORGANIZER, 'branding');

    expect(matrix.resolvedFor).toEqual([{ userId: PRIMARY, audience: 'organizer' }]);
  });

  it('keeps a consumer key as the caller’s', async () => {
    await resolver.can(CO_ORGANIZER, 'gift.send');

    expect(matrix.resolvedFor).toEqual([{ userId: HOST, audience: 'consumer' }]);
    expect(flags.switchesAsked).toEqual([]);
  });

  it('keeps a business-only key as the caller’s on a group route', async () => {
    await resolver.can(CO_ORGANIZER, 'reservations');

    expect(matrix.resolvedFor).toEqual([{ userId: HOST, audience: 'consumer' }]);
  });

  it('refuses a group with no organizer at plan', async () => {
    const decision = await resolver.can(
      { ...CO_ORGANIZER, planHolder: { userId: null, audience: 'organizer' } },
      'sponsors',
    );

    expect(decision).toEqual({ allowed: false, reason: 'plan' });
    expect(matrix.resolvedFor).toEqual([]);
  });

  it('answers to its own switch, never to business_plan_holder', async () => {
    flags.organizerPlanHolderOn = false;
    flags.planHolderOn = true;

    await resolver.can(CO_ORGANIZER, 'sponsors');

    expect(matrix.resolvedFor).toEqual([{ userId: HOST, audience: 'consumer' }]);
    expect(flags.switchesAsked).toEqual(['organizer_plan_holder']);
  });

  it('leaves business holders alone while only the organizer switch is on', async () => {
    await resolver.can(ON_THE_FLOOR, 'reservations');

    expect(matrix.resolvedFor).toEqual([{ userId: HOST, audience: 'consumer' }]);
    expect(flags.switchesAsked).toEqual(['business_plan_holder']);
  });

  it('reads the caller when the switch cannot be read', async () => {
    flags.planHolderThrows = true;

    await resolver.can(CO_ORGANIZER, 'sponsors');

    expect(matrix.resolvedFor).toEqual([{ userId: HOST, audience: 'consumer' }]);
  });

  it('hands step 5 the caller’s roles', async () => {
    await resolver.can(CO_ORGANIZER, 'sponsors');

    expect(rbac.rolesAsked).toEqual([['group.co_organizer']]);
  });

  it('usesPlanHolder follows the holder’s audience and switch', async () => {
    expect(await resolver.usesPlanHolder(CO_ORGANIZER, 'sponsors')).toBe(true);
    expect(await resolver.usesPlanHolder(CO_ORGANIZER, 'reservations')).toBe(false);
    flags.organizerPlanHolderOn = false;
    expect(await resolver.usesPlanHolder(CO_ORGANIZER, 'sponsors')).toBe(false);
  });
});
