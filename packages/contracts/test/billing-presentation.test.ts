/**
 * The plan and wallet screens' rules (TASK-094i · `PLAN-1`, `PAY-1`, `PAY-2`).
 *
 * `planControlOf` moved here from the web unchanged, so its table is the web's.
 * `storePlanControlOf` is the phone's, and the property that matters most is
 * swept rather than listed: **with a subscription live, the phone never offers
 * a purchase** — a second store product beside a live one bills twice.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  BILLING_STORES,
  CONSUMABLE_KINDS,
  consumablePacksByKind,
  planControlOf,
  planScreenLiveOf,
  storePlanControlOf,
  walletAllowanceSummary,
  type PlanScreenSubscription,
  type PublicPlan,
} from '../src/index.js';

const PLAN_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';

function plan(overrides: Partial<PublicPlan> = {}): PublicPlan {
  return {
    id: PLAN_ID,
    slug: 'a-plan',
    audience: 'consumer',
    name: 'A plan',
    description: null,
    price: { amount: 999, currency: 'GBP' },
    interval: 'monthly',
    trialDays: 0,
    introOffer: null,
    upgradePath: null,
    isDefault: false,
    quantityRule: null,
    firstTimeFree: false,
    ...overrides,
  } as PublicPlan;
}

function sub(overrides: Partial<PlanScreenSubscription> = {}): PlanScreenSubscription {
  return {
    id: 'sub-1',
    planId: OTHER_ID,
    status: 'active',
    store: 'web',
    perpetual: false,
    cancelAtPeriodEnd: false,
    ...overrides,
  };
}

describe('planControlOf (the web card, moved unchanged)', () => {
  it.each([
    ['the live plan', plan(), sub({ planId: PLAN_ID }), true, 'current'],
    ['the free tier to a visitor', plan({ isDefault: true }), undefined, false, 'free'],
    ['the free tier with nothing live', plan({ isDefault: true }), undefined, true, 'current'],
    ['the free tier beside a paid plan', plan({ isDefault: true }), sub(), true, 'included'],
    ['a paid plan with no price here', plan({ price: null }), undefined, true, 'unavailable'],
    ['beside a store subscription', plan(), sub({ store: 'apple' }), true, 'managed_elsewhere'],
    ['beside a lifetime plan', plan(), sub({ perpetual: true }), true, 'held'],
    ['a lifetime plan', plan({ interval: 'lifetime' }), undefined, true, 'buy'],
    ['nothing live', plan(), undefined, true, 'subscribe'],
    ['a web subscription live', plan(), sub(), true, 'change'],
  ] as const)('%s', (_label, p, live, signedIn, expected) => {
    expect(planControlOf(p, live, signedIn)).toBe(expected);
  });

  it('cancel is offered only for a renewing web subscription', () => {
    expect(planScreenLiveOf([sub()]).cancellable).toBe(true);
    expect(planScreenLiveOf([sub({ store: 'google' })]).cancellable).toBe(false);
    expect(planScreenLiveOf([sub({ perpetual: true })]).cancellable).toBe(false);
    expect(planScreenLiveOf([sub({ cancelAtPeriodEnd: true })]).cancellable).toBe(false);
    expect(planScreenLiveOf([sub({ status: 'expired' })])).toEqual({
      live: undefined,
      cancellable: false,
    });
  });
});

describe('storePlanControlOf (the phone card)', () => {
  const base = { signedIn: true, soldHere: true, deviceStore: 'google' as const };

  it.each([
    ['the live plan', { plan: plan(), live: sub({ planId: PLAN_ID }) }, 'current'],
    [
      'the free tier, nothing live',
      { plan: plan({ isDefault: true }), live: undefined },
      'current',
    ],
    ['the free tier beside a plan', { plan: plan({ isDefault: true }), live: sub() }, 'included'],
    [
      'a lifetime plan held',
      { plan: plan(), live: sub({ perpetual: true, store: 'google' }) },
      'held',
    ],
    ['a card subscription live', { plan: plan(), live: sub({ store: 'web' }) }, 'managed_on_web'],
    [
      'this store bills the live one',
      { plan: plan(), live: sub({ store: 'google' }) },
      'change_in_store',
    ],
    [
      'the other store bills it',
      { plan: plan(), live: sub({ store: 'apple' }) },
      'managed_elsewhere',
    ],
    ['a subscription sold here', { plan: plan(), live: undefined }, 'subscribe'],
    ['a lifetime plan sold here', { plan: plan({ interval: 'lifetime' }), live: undefined }, 'buy'],
  ] as const)('%s', (_label, input, expected) => {
    expect(storePlanControlOf({ ...base, ...input })).toBe(expected);
  });

  it('a plan the store does not sell is not_in_store, whatever the web price', () => {
    expect(storePlanControlOf({ ...base, plan: plan(), live: undefined, soldHere: false })).toBe(
      'not_in_store',
    );
    // The web price is irrelevant on the phone: the store's product decides.
    expect(storePlanControlOf({ ...base, plan: plan({ price: null }), live: undefined })).toBe(
      'subscribe',
    );
  });

  it('a visitor is asked to sign in, and the free tier is free', () => {
    expect(storePlanControlOf({ ...base, signedIn: false, plan: plan(), live: undefined })).toBe(
      'sign_in',
    );
    // Signed out there is no store session, so nothing is "sold here" yet.
    expect(
      storePlanControlOf({
        ...base,
        signedIn: false,
        soldHere: false,
        plan: plan(),
        live: undefined,
      }),
    ).toBe('sign_in');
    expect(
      storePlanControlOf({
        ...base,
        signedIn: false,
        plan: plan({ isDefault: true }),
        live: undefined,
      }),
    ).toBe('free');
  });

  it('never offers a purchase while any subscription is live', () => {
    const control = fc.record({
      interval: fc.constantFrom('weekly', 'monthly', 'annual', 'lifetime' as const),
      isDefault: fc.boolean(),
      liveStore: fc.constantFrom('web', ...BILLING_STORES),
      perpetual: fc.boolean(),
      samePlan: fc.boolean(),
      soldHere: fc.boolean(),
      signedIn: fc.boolean(),
      deviceStore: fc.constantFrom(null, ...BILLING_STORES),
    });
    fc.assert(
      fc.property(control, (input) => {
        const result = storePlanControlOf({
          plan: plan({ interval: input.interval, isDefault: input.isDefault }),
          live: sub({
            store: input.liveStore,
            perpetual: input.perpetual,
            planId: input.samePlan ? PLAN_ID : OTHER_ID,
          }),
          signedIn: input.signedIn,
          soldHere: input.soldHere,
          deviceStore: input.deviceStore,
        });
        return result !== 'subscribe' && result !== 'buy' && result !== 'sign_in';
      }),
    );
  });
});

describe('walletAllowanceSummary', () => {
  it('says none rather than a bare zero, and unlimited without counting', () => {
    expect(
      walletAllowanceSummary({ granted: false, unlimited: false, limit: null, resetsAt: null }),
    ).toEqual({ kind: 'none' });
    expect(
      walletAllowanceSummary({ granted: true, unlimited: true, limit: null, resetsAt: null }),
    ).toEqual({ kind: 'unlimited' });
    expect(
      walletAllowanceSummary({
        granted: true,
        unlimited: false,
        limit: 3,
        resetsAt: '2026-10-05T00:00:00.000Z',
      }),
    ).toEqual({ kind: 'weekly', count: 3, resetsAt: '2026-10-05T00:00:00.000Z' });
  });
});

describe('consumablePacksByKind', () => {
  it('groups in catalogue order, smallest first, and leaves an empty kind out', () => {
    const packs = [
      { id: 'b', kind: 'note' as const, quantity: 5 },
      { id: 'a', kind: 'note' as const, quantity: 5 },
      { id: 'c', kind: 'superswipe' as const, quantity: 10 },
      { id: 'd', kind: 'superswipe' as const, quantity: 1 },
    ];
    const grouped = consumablePacksByKind(packs, (pack) => pack.id);
    expect(grouped.map((group) => group.kind)).toEqual(
      CONSUMABLE_KINDS.filter((kind) => kind === 'note' || kind === 'superswipe'),
    );
    const superswipes = grouped.find((group) => group.kind === 'superswipe');
    expect(superswipes?.packs.map((pack) => pack.id)).toEqual(['d', 'c']);
    expect(grouped.find((group) => group.kind === 'note')?.packs.map((pack) => pack.id)).toEqual([
      'a',
      'b',
    ]);
  });
});
