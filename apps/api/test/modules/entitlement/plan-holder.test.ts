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
  planHolder: { userId: OWNER },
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
      { ...ON_THE_FLOOR, planHolder: { userId: null } },
      'reservations',
    );

    expect(decision).toEqual({ allowed: false, reason: 'plan' });
    expect(matrix.resolvedFor).toEqual([]);
  });

  it('reads the caller in every case while the switch is off', async () => {
    flags.planHolderOn = false;

    await resolver.can(ON_THE_FLOOR, 'reservations');
    await resolver.can({ ...ON_THE_FLOOR, planHolder: { userId: null } }, 'kiosk');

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
      { planHolder: { userId: OWNER }, categoryIds: [] },
      'reservations',
    );

    expect(decision).toEqual({ allowed: false, reason: 'plan' });
    expect(matrix.resolvedFor).toEqual([]);
  });

  it('usesPlanHolder answers what RequiresGuard needs to order the role check', async () => {
    expect(await resolver.usesPlanHolder(ON_THE_FLOOR, 'reservations')).toBe(true);
    expect(await resolver.usesPlanHolder(ON_THE_FLOOR, 'gift.send')).toBe(false);
    flags.planHolderOn = false;
    expect(await resolver.usesPlanHolder(ON_THE_FLOOR, 'reservations')).toBe(false);
  });
});
