/**
 * A listing's add-ons on the billing page — the pure half (TASK-324 · `PLAN-4`).
 */

import { describe, expect, it } from 'vitest';

import { addablePlans, basePlans, perDayMinor } from '@/lib/billing-form';
import en from '../../messages/en.json';
import es from '../../messages/es.json';

/** Every leaf key of a message block, dotted and sorted. */
function keys(value: object): string[] {
  return Object.entries(value)
    .flatMap(([key, child]) =>
      typeof child === 'object' && child !== null
        ? keys(child as object).map((inner) => `${key}.${inner}`)
        : [key],
    )
    .toSorted();
}

const plans = [{ id: 'pro' }, { id: 'branded' }, { id: 'enhanced' }, { id: 'licence' }];
const ADD_ONS = ['branded', 'enhanced', 'licence', 'not-on-sale-here'];

describe('what may be added to a listing', () => {
  it('offers the add-ons on sale that the listing does not hold', () => {
    expect(addablePlans(plans, ADD_ONS, ['branded']).map((plan) => plan.id)).toEqual([
      'enhanced',
      'licence',
    ]);
    expect(addablePlans(plans, ADD_ONS, ['branded', 'enhanced', 'licence'])).toEqual([]);
    // With no add-on named by any plan, nothing can be added.
    expect(addablePlans(plans, [], [])).toEqual([]);
  });

  it('keeps add-ons out of the account’s own plans, and base plans out of the add-ons', () => {
    expect(basePlans(plans, ADD_ONS).map((plan) => plan.id)).toEqual(['pro']);
    expect(basePlans(plans, []).map((plan) => plan.id)).toEqual([
      'pro',
      'branded',
      'enhanced',
      'licence',
    ]);
    expect(addablePlans(plans, ADD_ONS, []).map((plan) => plan.id)).not.toContain('pro');
  });
});

describe('the per-day estimate', () => {
  it('divides a price by the days in its interval, in whole minor units', () => {
    expect(perDayMinor(3_000, 'monthly')).toBe(99);
    expect(perDayMinor(700, 'weekly')).toBe(100);
    expect(perDayMinor(36_500, 'annual')).toBe(100);
  });

  it('says nothing for a price with no period, or no price', () => {
    expect(perDayMinor(10_000, 'lifetime')).toBeNull();
    expect(perDayMinor(0, 'monthly')).toBeNull();
    expect(perDayMinor(3_000, 'fortnightly')).toBeNull();
  });
});

describe('the add-on wording', () => {
  it('has the same keys in both languages, and a phrase for every recurring interval', () => {
    expect(keys(es.billing.addOns)).toEqual(keys(en.billing.addOns));
    expect(Object.keys(en.billing.addOns.per).toSorted()).toEqual(
      ['weekly', 'monthly', 'quarterly', 'semiannual', 'annual'].toSorted(),
    );
  });
});
