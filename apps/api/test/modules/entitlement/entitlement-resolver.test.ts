/**
 * The PDD §6 pipeline: every deny reason, and the order they run in
 * (`PLAN-2`).
 *
 * This is the P14 acceptance criterion "**unit tests for every deny reason and
 * their order**", and the second half is the interesting one. Asserting that a
 * flag denial says `flag` is nearly free; asserting that a request failing
 * *every* step says `flag` is what fixes the order as a contract rather than as
 * an accident of how the method happens to be written.
 *
 * So the order tests below all take the same shape: make every step from one
 * onwards refuse, and assert both that the earliest reason is the answer and
 * that no later step was consulted. The second assertion is what makes the
 * ordering of step 6 load-bearing — it is the only step with a side effect, and
 * a request some earlier step was going to refuse must not have spent an
 * allowance on the way to being refused.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import type { EntitlementContext } from '../../../src/modules/entitlement/can/entitlement-context.js';
import {
  BOOLEAN_KEY,
  FakeFlags,
  FakeGeo,
  FakeMatrix,
  FakeModes,
  FakeQuotas,
  FakeRbac,
  QUOTA_KEY,
  StepLog,
} from './support/fakes.js';

const CALLER: EntitlementContext = {
  userId: '11111111-1111-4111-8111-111111111111',
  audience: 'consumer',
  roles: [],
  country: 'US',
};

let log: StepLog;
let flags: FakeFlags;
let geo: FakeGeo;
let modes: FakeModes;
let matrix: FakeMatrix;
let rbac: FakeRbac;
let quotas: FakeQuotas;
let resolver: EntitlementResolver;

beforeEach(() => {
  log = new StepLog();
  flags = new FakeFlags(log);
  geo = new FakeGeo(log);
  modes = new FakeModes(log);
  matrix = new FakeMatrix(log);
  rbac = new FakeRbac(log);
  quotas = new FakeQuotas(log);

  resolver = new EntitlementResolver(
    flags as never,
    geo as never,
    modes as never,
    matrix as never,
    rbac as never,
    quotas as never,
  );
});

/** Make every step refuse, so only the order decides the answer. */
function refuseEverything(): void {
  flags.on = false;
  geo.eligibleResult = false;
  modes.eligibleResult = false;
  matrix.resolution = { granted: false, limit: null, period: null, planIds: [] };
  rbac.allowsResult = false;
  quotas.outcome = { allowed: false, remaining: 0, limit: 5, resetsAt: '2026-09-14T00:00:00.000Z' };
}

/** A grant that reaches step 6 with something to spend. */
function grantQuota(limit: number | null = 5): void {
  matrix.resolution = { granted: true, limit, period: 'weekly', planIds: ['plan-1'] };
}

describe('EntitlementResolver — the happy path', () => {
  it('allows a boolean capability and never touches the quota counter', async () => {
    matrix.resolution = { granted: true, limit: null, period: null, planIds: ['plan-1'] };

    const decision = await resolver.can(CALLER, BOOLEAN_KEY, { consume: true });

    expect(decision.allowed).toBe(true);
    expect(log.asked).toEqual(['flag', 'geo', 'mode', 'plan', 'role']);
    expect(quotas.consumed).toHaveLength(0);
  });

  it('runs all six steps for a quota capability and reports what is left', async () => {
    grantQuota();

    const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });

    expect(log.asked).toEqual(['flag', 'geo', 'mode', 'plan', 'role', 'quota']);
    expect(decision).toEqual({
      allowed: true,
      entitlement: { limit: 5, remaining: 4, resetsAt: '2026-09-14T00:00:00.000Z' },
    });
  });

  it('hands the guard a receipt only when a metered allowance was actually spent', async () => {
    grantQuota();
    const spent = await resolver.decide(CALLER, QUOTA_KEY, { consume: true });
    expect(spent.consumed).toEqual({
      userId: CALLER.userId,
      featureKey: QUOTA_KEY,
      limit: 5,
      period: 'weekly',
      region: 'US',
    });

    // Unlimited: nothing was counted, so there is nothing to hand back.
    log.reset();
    grantQuota(null);
    const unmetered = await resolver.decide(CALLER, QUOTA_KEY, { consume: true });
    expect(unmetered.consumed).toBeUndefined();
  });
});

describe('EntitlementResolver — every deny reason', () => {
  it('deny("flag") when the capability is switched off', async () => {
    flags.on = false;
    const decision = await resolver.can(CALLER, QUOTA_KEY);
    expect(decision).toEqual({ allowed: false, reason: 'flag' });
  });

  it('deny("geo") when it is not available here', async () => {
    geo.eligibleResult = false;
    const decision = await resolver.can(CALLER, QUOTA_KEY);
    expect(decision).toEqual({ allowed: false, reason: 'geo' });
  });

  it('deny("mode") when the caller has not turned the mode on', async () => {
    modes.eligibleResult = false;
    const decision = await resolver.can(CALLER, QUOTA_KEY);
    expect(decision).toEqual({ allowed: false, reason: 'mode' });
  });

  it('deny("plan") with the upgrade path when no plan grants it', async () => {
    matrix.resolution = {
      granted: false,
      limit: null,
      period: null,
      planIds: [],
      upgradePath: 'premium',
    };

    const decision = await resolver.can(CALLER, QUOTA_KEY);
    expect(decision).toEqual({ allowed: false, reason: 'plan', upgradePath: 'premium' });
  });

  it('deny("plan") with no upgrade path when nothing on sale grants it', async () => {
    // The shipped state: `entitlements` is empty, so no plan can be offered.
    matrix.resolution = { granted: false, limit: null, period: null, planIds: [] };

    const decision = await resolver.can(CALLER, QUOTA_KEY);
    expect(decision).toEqual({ allowed: false, reason: 'plan' });
  });

  it('deny("role") when the plan grants it but the person may not use it', async () => {
    rbac.allowsResult = false;
    const decision = await resolver.can(CALLER, QUOTA_KEY);
    expect(decision).toEqual({ allowed: false, reason: 'role' });
  });

  it('deny("quota") with the reset time when the allowance is spent', async () => {
    grantQuota();
    quotas.outcome = {
      allowed: false,
      remaining: 0,
      limit: 5,
      resetsAt: '2026-09-14T00:00:00.000Z',
    };

    const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });
    expect(decision).toEqual({
      allowed: false,
      reason: 'quota',
      resetsAt: '2026-09-14T00:00:00.000Z',
    });
  });
});

describe('EntitlementResolver — the order is the contract', () => {
  beforeEach(() => {
    refuseEverything();
  });

  it('flag beats every later step, and none of them is consulted', async () => {
    const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });

    expect(decision).toEqual({ allowed: false, reason: 'flag' });
    expect(log.asked).toEqual(['flag']);
  });

  it('geo beats mode, plan, role and quota', async () => {
    flags.on = true;

    const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });

    expect(decision).toEqual({ allowed: false, reason: 'geo' });
    expect(log.asked).toEqual(['flag', 'geo']);
  });

  it('mode beats plan, role and quota — an unenabled mode is not an upsell', async () => {
    flags.on = true;
    geo.eligibleResult = true;

    const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });

    expect(decision).toEqual({ allowed: false, reason: 'mode' });
    expect(log.asked).toEqual(['flag', 'geo', 'mode']);
  });

  it('plan beats role and quota, so a team member is told what to buy', async () => {
    flags.on = true;
    geo.eligibleResult = true;
    modes.eligibleResult = true;

    const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });

    expect(decision).toEqual({ allowed: false, reason: 'plan' });
    expect(log.asked).toEqual(['flag', 'geo', 'mode', 'plan']);
  });

  it('role beats quota, and no allowance is spent on a request role refuses', async () => {
    flags.on = true;
    geo.eligibleResult = true;
    modes.eligibleResult = true;
    grantQuota();

    const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });

    expect(decision).toEqual({ allowed: false, reason: 'role' });
    expect(log.asked).toEqual(['flag', 'geo', 'mode', 'plan', 'role']);
    // The point of putting the only side-effecting step last.
    expect(quotas.consumed).toHaveLength(0);
  });

  it('quota is what is left when the first five allow', async () => {
    flags.on = true;
    geo.eligibleResult = true;
    modes.eligibleResult = true;
    rbac.allowsResult = true;
    grantQuota();

    const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });

    expect(decision).toMatchObject({ allowed: false, reason: 'quota' });
    expect(log.asked).toEqual(['flag', 'geo', 'mode', 'plan', 'role', 'quota']);
  });

  it('reports the reasons in exactly the DENY_REASONS order as each step is fixed', async () => {
    // The whole ladder in one assertion: repair one step at a time and the
    // reported reason walks down the list PDD §6 fixes.
    const reasons: string[] = [];
    const repairs: (() => void)[] = [
      () => {
        flags.on = true;
      },
      () => {
        geo.eligibleResult = true;
      },
      () => {
        modes.eligibleResult = true;
      },
      () => {
        grantQuota();
      },
      () => {
        rbac.allowsResult = true;
      },
    ];

    for (const repair of repairs) {
      // oxlint-disable-next-line no-await-in-loop
      const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });
      if (!decision.allowed) reasons.push(decision.reason);
      repair();
    }
    const last = await resolver.can(CALLER, QUOTA_KEY, { consume: true });
    if (!last.allowed) reasons.push(last.reason);

    expect(reasons).toEqual(['flag', 'geo', 'mode', 'plan', 'role', 'quota']);
  });
});

describe('EntitlementResolver — every failure denies', () => {
  it.each([
    ['flag', () => (flags.throws = true), 'flag'],
    ['geo', () => (geo.throws = true), 'geo'],
    ['mode', () => (modes.throws = true), 'mode'],
    ['plan', () => (matrix.throws = true), 'plan'],
  ])('a %s step that throws denies with that reason', async (_name, breakIt, reason) => {
    breakIt();
    const decision = await resolver.can(CALLER, QUOTA_KEY);
    expect(decision).toEqual({ allowed: false, reason });
  });

  it('a quota counter that throws denies with reason quota', async () => {
    grantQuota();
    quotas.throws = true;

    const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });
    expect(decision).toEqual({ allowed: false, reason: 'quota' });
  });

  it('an unreachable store never widens access', async () => {
    // Every step broken at once: the answer is still a refusal, from the first.
    flags.throws = true;
    geo.throws = true;
    modes.throws = true;
    matrix.throws = true;
    quotas.throws = true;

    const decision = await resolver.can(CALLER, QUOTA_KEY, { consume: true });
    expect(decision.allowed).toBe(false);
  });
});

describe('EntitlementResolver — anonymous callers', () => {
  it('refuses at the plan step without querying, and offers no upgrade path', async () => {
    // Pointing a logged-out visitor at a plan invites them to buy something
    // they cannot yet be subscribed to; the sign-in prompt is the client's job.
    const decision = await resolver.can({}, BOOLEAN_KEY);

    expect(decision).toEqual({ allowed: false, reason: 'plan' });
    expect(log.asked).toEqual(['flag', 'geo', 'mode']);
  });

  it('still runs the three steps above the plan, so a flagged-off key says flag', async () => {
    flags.on = false;
    const decision = await resolver.can({}, BOOLEAN_KEY);
    expect(decision).toEqual({ allowed: false, reason: 'flag' });
  });
});

describe('EntitlementResolver — peek versus consume', () => {
  it('peeks by default, so a caller that forgets cannot spend an allowance', async () => {
    grantQuota();
    await resolver.can(CALLER, QUOTA_KEY);

    expect(quotas.peeked).toHaveLength(1);
    expect(quotas.consumed).toHaveLength(0);
  });

  it('canAll never consumes, whatever it is asked', async () => {
    grantQuota();
    // Only the quota-kind key reaches step 6; the boolean one stops at role.
    matrix.byKey.set(BOOLEAN_KEY, {
      granted: true,
      limit: null,
      period: null,
      planIds: ['plan-1'],
    });

    const decisions = await resolver.canAll(CALLER, [QUOTA_KEY, BOOLEAN_KEY]);

    expect(Object.keys(decisions)).toEqual([QUOTA_KEY, BOOLEAN_KEY]);
    expect(quotas.consumed).toHaveLength(0);
    expect(quotas.peeked).toHaveLength(1);
  });

  it('canAll skips a key that is not catalogued rather than failing the batch', async () => {
    const decisions = await resolver.canAll(CALLER, ['dating.telepathy' as never, BOOLEAN_KEY]);

    expect(Object.keys(decisions)).toEqual([BOOLEAN_KEY]);
  });

  it('release goes through to the quota service', async () => {
    grantQuota();
    const { consumed } = await resolver.decide(CALLER, QUOTA_KEY, { consume: true });

    await resolver.release(consumed!);
    expect(quotas.released).toEqual([consumed]);
  });
});

describe('EntitlementResolver.planIdsOf (P66)', () => {
  it('answers the cached matrix’s plan ids, and none for an anonymous caller', async () => {
    matrix.matrix = { planIds: ['plan-free', 'plan-premium'], grants: {} };
    expect(await resolver.planIdsOf(CALLER)).toEqual(['plan-free', 'plan-premium']);
    expect(await resolver.planIdsOf({ country: 'US' })).toEqual([]);
    expect(await resolver.planIdsOf({ userId: CALLER.userId })).toEqual([]);
  });
});
