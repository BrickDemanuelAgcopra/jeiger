/**
 * `GET /plans` — the catalogue a buyer sees (`PLAN-1`, `TASK-033`).
 *
 * Two properties, and both are about what is *not* returned:
 *
 * 1. **Only `active` plans.** A draft is being written and a retired one nobody
 *    may join, so returning either would be a subscribe button that refuses —
 *    or worse, one that works and puts somebody on a plan being drafted.
 * 2. **Nothing an administrator decides in private.** Store product ids,
 *    eligibility lists, geo pricing, tax, who last edited it. A public price
 *    list is a price list; it is not the commercial plan behind the prices.
 */

import { describe, expect, it } from 'vitest';

import { PlansController } from '../../../src/modules/entitlement/plans/plans.controller.js';
import type { PlanService } from '../../../src/modules/entitlement/plans/plan.service.js';
import type { Plan } from '../../../src/modules/entitlement/entities/plan.entity.js';

function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'business_standard',
    audience: 'business',
    name: 'Standard',
    description: 'For a single location.',
    priceJson: { amount: 2_900, currency: 'GBP' },
    interval: 'monthly',
    geoPricingJson: { US: { amount: 3_500, currency: 'USD' } },
    trialDays: 14,
    introOfferJson: null,
    addonsJson: [],
    upgradePath: null,
    graceDays: 7,
    taxJson: { inclusive: true },
    categoryEligibility: ['22222222-2222-4222-8222-222222222222'],
    countryEligibility: ['GB'],
    storeProductsJson: { apple: 'com.jeiger.standard' },
    status: 'active',
    isDefault: false,
    updatedBy: '33333333-3333-4333-8333-333333333333',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  } as unknown as Plan;
}

function controllerWith(plans: Plan[]): {
  controller: PlansController;
  asked: (string | undefined)[];
} {
  const asked: (string | undefined)[] = [];
  const service = {
    list: async (audience?: string) => {
      asked.push(audience);
      return plans;
    },
  } as unknown as PlanService;

  return { controller: new PlansController(service), asked };
}

describe('GET /plans', () => {
  it('returns the plans on sale', async () => {
    const { controller } = controllerWith([plan()]);

    const items = await controller.list({});

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      slug: 'business_standard',
      name: 'Standard',
      interval: 'monthly',
      trialDays: 14,
      price: { amount: 2_900, currency: 'GBP' },
    });
  });

  it('drops a draft and a retired plan', async () => {
    const { controller } = controllerWith([
      plan({ slug: 'live', status: 'active' }),
      plan({ slug: 'being_written', status: 'draft' }),
      plan({ slug: 'gone', status: 'retired' }),
    ]);

    const items = await controller.list({});
    expect(items.map((item) => item.slug)).toEqual(['live']);
  });

  it('publishes no field an administrator decides in private', async () => {
    const { controller } = controllerWith([plan()]);

    const [item] = await controller.list({});
    const keys = Object.keys(item ?? {});

    for (const secret of [
      'storeProducts',
      'categoryEligibility',
      'countryEligibility',
      'geoPricing',
      'tax',
      'addons',
      'graceDays',
      'status',
      'updatedBy',
    ]) {
      expect(keys).not.toContain(secret);
    }
    // And the serialised row does not carry them under another name either.
    expect(JSON.stringify(item)).not.toContain('com.jeiger.standard');
  });

  it('passes the audience through, so a dashboard asks only for business plans', async () => {
    const { controller, asked } = controllerWith([]);
    await controller.list({ audience: 'business' });

    expect(asked).toEqual(['business']);
  });

  it('answers an empty list rather than failing when nothing is on sale', async () => {
    const { controller } = controllerWith([plan({ status: 'draft' })]);
    await expect(controller.list({})).resolves.toEqual([]);
  });
});
