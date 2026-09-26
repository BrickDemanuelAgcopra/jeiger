/**
 * TASK-092f · per-group pricing and free-Starter eligibility: the quantity rule,
 * the plan builder's refusals, and "first-time".
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  PER_GROUP_BILLABLE_STATUSES,
  PlanInputSchema,
  PlanQuantityRuleSchema,
  firstTimeOrganizer,
  planQuantity,
} from '../src/index.js';

const BASE = {
  name: 'Pro',
  price: { amount: 1_500, currency: 'USD' },
  interval: 'monthly',
  status: 'active',
} as const;

describe('planQuantity', () => {
  const perGroup = PlanQuantityRuleSchema.parse({ model: 'per_group' });

  it('bills a flat plan one unit whatever the count', () => {
    expect(planQuantity(null, 0)).toBe(1);
    expect(planQuantity(null, 7)).toBe(1);
  });

  it('bills a per-group plan one unit per group, never below its minimum', () => {
    expect(perGroup.minimumQuantity).toBe(1);
    expect(planQuantity(perGroup, 0)).toBe(1);
    expect(planQuantity(perGroup, 1)).toBe(1);
    expect(planQuantity(perGroup, 4)).toBe(4);
    expect(planQuantity({ model: 'per_group', minimumQuantity: 3 }, 2)).toBe(3);
  });

  it('follows the group count exactly above the minimum, and never falls below it', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 0, max: 500 }),
        (minimumQuantity, groups) => {
          const quantity = planQuantity({ model: 'per_group', minimumQuantity }, groups);
          expect(quantity).toBeGreaterThanOrEqual(minimumQuantity);
          expect(
            quantity === groups || (quantity === minimumQuantity && groups < minimumQuantity),
          ).toBe(true);
          // One more group never lowers the price.
          expect(
            planQuantity({ model: 'per_group', minimumQuantity }, groups + 1),
          ).toBeGreaterThanOrEqual(quantity);
        },
      ),
    );
  });

  it('refuses a count that is not a count, rather than billing it', () => {
    expect(() => planQuantity(perGroup, -1)).toThrow(RangeError);
    expect(() => planQuantity(perGroup, 1.5)).toThrow(RangeError);
  });

  it('refuses a minimum of zero: that would be a free tier nobody decided (q812)', () => {
    expect(
      PlanQuantityRuleSchema.safeParse({ model: 'per_group', minimumQuantity: 0 }).success,
    ).toBe(false);
  });

  it('charges for live groups only (q811)', () => {
    expect(PER_GROUP_BILLABLE_STATUSES).toEqual(['approved']);
  });
});

describe('the plan builder', () => {
  it('accepts a per-group, first-time-free recurring plan', () => {
    const parsed = PlanInputSchema.parse({
      ...BASE,
      quantityRule: { model: 'per_group' },
      firstTimeFree: true,
    });
    expect(parsed.quantityRule).toEqual({ model: 'per_group', minimumQuantity: 1 });
    expect(parsed.firstTimeFree).toBe(true);
  });

  it('defaults to a flat, paid plan', () => {
    const parsed = PlanInputSchema.parse(BASE);
    expect(parsed.quantityRule).toBeUndefined();
    expect(parsed.firstTimeFree).toBe(false);
  });

  it.each([
    [
      'a lifetime plan priced per group',
      { interval: 'lifetime', quantityRule: { model: 'per_group' } },
      'quantityRule',
    ],
    [
      'a per-group plan sold in an app store',
      { quantityRule: { model: 'per_group' }, storeProducts: { apple: 'com.jeiger.pro' } },
      'quantityRule',
    ],
    [
      'a lifetime plan free for first-timers',
      { interval: 'lifetime', firstTimeFree: true },
      'firstTimeFree',
    ],
    [
      'an audience default free for first-timers',
      { interval: 'lifetime', isDefault: true, firstTimeFree: true },
      'firstTimeFree',
    ],
  ] as const)('refuses %s', (_label, overrides, path) => {
    const result = PlanInputSchema.safeParse({ ...BASE, ...overrides });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toContain(path);
  });
});

describe('firstTimeOrganizer (q813)', () => {
  it('is true for an account with no organizer subscription, whatever else it held', () => {
    expect(firstTimeOrganizer({ subscriptions: [] })).toBe(true);
    expect(
      firstTimeOrganizer({ subscriptions: [{ audience: 'consumer' }, { audience: 'business' }] }),
    ).toBe(true);
  });

  it('is false once the account has held any organizer subscription, in any status', () => {
    expect(
      firstTimeOrganizer({ subscriptions: [{ audience: 'consumer' }, { audience: 'organizer' }] }),
    ).toBe(false);
  });
});
