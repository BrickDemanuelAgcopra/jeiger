/**
 * `PlanPricingService` — one precedence rule, and the four ways a plan is not
 * for sale (`PLAN-1`, `PLAN-3`, feature map §29).
 *
 * > **intro offer > geo pricing > list price.**
 *
 * The rule is stated in one place so `modules/commerce` cannot get it wrong, and
 * it is worth a test per arm because each arm is a charge somebody sees:
 *
 * 1. **Geo pricing replaces the list price** rather than discounting it. It is
 *    "the price in this country", so `listAmount` becomes the country's amount —
 *    which is what a client rendering "£4 for three months, then £8" needs.
 * 2. **An intro offer discounts whatever the list price turned out to be**, so a
 *    country with both pays the intro amount against the local list.
 * 3. **A currency mismatch falls back to the list price and warns.** An intro
 *    price written in USD on a plan that sells in GBP would otherwise be a charge
 *    that is silently wrong in one market; that is a plan-builder mistake, and
 *    billing does not paper over it by converting.
 * 4. **Four states are not sellable at all** — draft, retired, the audience
 *    default, and a plan whose country list excludes the caller — because
 *    otherwise a client could subscribe to a plan by guessing its id.
 */

import { describe, expect, it, vi } from 'vitest';

import { PlanPricingService } from '../../../src/modules/entitlement/subscriptions/plan-pricing.service.js';

const plan = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'plan-premium',
  name: 'Premium',
  audience: 'consumer',
  interval: 'monthly',
  status: 'active',
  isDefault: false,
  priceJson: { amount: 800, currency: 'GBP' },
  geoPricingJson: {},
  introOfferJson: null,
  trialDays: 7,
  graceDays: 3,
  countryEligibility: [],
  ...over,
});

const serviceFor = (
  row: Record<string, unknown> | null,
): { service: PlanPricingService; logged: string[]; queries: unknown[] } => {
  const queries: unknown[] = [];
  // TASK-092c · no book rows and no running test: the plan's own fields are
  // the whole book, which is what these four arms are about.
  const service = new PlanPricingService(
    {
      findOne: async (options: unknown) => {
        queries.push(options);
        return row;
      },
    } as never,
    { find: async () => [] } as never,
    { findOne: async () => null } as never,
  );

  const logged: string[] = [];
  const logger = (service as unknown as { logger: { warn: (message: string) => void } }).logger;
  vi.spyOn(logger, 'warn').mockImplementation((message: unknown) => {
    logged.push(String(message));
  });

  return { service, logged, queries };
};

describe('a plan that is for sale', () => {
  it('answers the list price, with every field billing needs', async () => {
    const { service, queries } = serviceFor(plan());

    expect(await service.priceFor('plan-premium')).toEqual({
      planId: 'plan-premium',
      name: 'Premium',
      audience: 'consumer',
      interval: 'monthly',
      amount: 800,
      currency: 'GBP',
      listAmount: 800,
      introPeriods: 0,
      // TASK-092c · the book's facts: no intro, the web, the plan's own fields.
      introAmount: null,
      platform: 'web',
      priceRowId: null,
      priceTest: null,
      trialDays: 7,
      graceDays: 3,
      countryEligibility: [],
    });
    expect(queries[0]).toEqual({ where: { id: 'plan-premium' } });
  });

  it('replaces the list price with the country’s, reporting it as the list amount', async () => {
    const { service } = serviceFor(
      plan({ geoPricingJson: { PT: { amount: 600, currency: 'EUR' } } }),
    );

    // Geo pricing is a different list price, not a discount, so `listAmount`
    // follows it — a client showing "then €6" must not show "then £8".
    expect(await service.priceFor('plan-premium', 'PT')).toMatchObject({
      amount: 600,
      currency: 'EUR',
      listAmount: 600,
    });
  });

  it('falls back to the global price for a country with no entry', async () => {
    const { service } = serviceFor(
      plan({ geoPricingJson: { PT: { amount: 600, currency: 'EUR' } } }),
    );

    expect(await service.priceFor('plan-premium', 'DE')).toMatchObject({
      amount: 800,
      currency: 'GBP',
    });
  });

  it('ignores geo pricing entirely when no country is known', async () => {
    const { service } = serviceFor(
      plan({ geoPricingJson: { PT: { amount: 600, currency: 'EUR' } } }),
    );

    expect(await service.priceFor('plan-premium')).toMatchObject({
      amount: 800,
      currency: 'GBP',
    });
  });

  it('discounts the list price with an intro offer and reports both', async () => {
    const { service } = serviceFor(
      plan({ introOfferJson: { price: { amount: 400, currency: 'GBP' }, periods: 3 } }),
    );

    expect(await service.priceFor('plan-premium')).toMatchObject({
      amount: 400,
      currency: 'GBP',
      listAmount: 800,
      introPeriods: 3,
    });
  });

  it('discounts the country’s price, not the global one, when both apply', async () => {
    const { service } = serviceFor(
      plan({
        geoPricingJson: { PT: { amount: 600, currency: 'EUR' } },
        introOfferJson: { price: { amount: 300, currency: 'EUR' }, periods: 2 },
      }),
    );

    expect(await service.priceFor('plan-premium', 'PT')).toMatchObject({
      amount: 300,
      currency: 'EUR',
      listAmount: 600,
      introPeriods: 2,
    });
  });

  it('charges the list price and warns when the intro currency disagrees', async () => {
    const { service, logged } = serviceFor(
      plan({ introOfferJson: { price: { amount: 400, currency: 'USD' }, periods: 3 } }),
    );

    const price = await service.priceFor('plan-premium');

    expect(price).toMatchObject({ amount: 800, currency: 'GBP', introPeriods: 0 });
    expect(logged[0]).toContain('intro offer in USD but sells in GBP');
    expect(logged[0]).toContain('Fix the plan rather than converting');
  });

  it('warns when the intro currency disagrees with the *country’s* currency', async () => {
    // The mismatch is against the price actually being charged, so a GBP intro
    // on a plan priced in EUR for Portugal is still wrong.
    const { service, logged } = serviceFor(
      plan({
        geoPricingJson: { PT: { amount: 600, currency: 'EUR' } },
        introOfferJson: { price: { amount: 300, currency: 'GBP' }, periods: 2 },
      }),
    );

    expect(await service.priceFor('plan-premium', 'PT')).toMatchObject({
      amount: 600,
      introPeriods: 0,
    });
    expect(logged[0]).toContain('intro offer in GBP but sells in EUR');
  });

  it('says nothing when there is no intro offer at all', async () => {
    const { service, logged } = serviceFor(plan());

    await service.priceFor('plan-premium');

    expect(logged).toEqual([]);
  });

  it('sells to a country on the eligibility list', async () => {
    const { service } = serviceFor(plan({ countryEligibility: ['GB', 'IE'] }));

    expect(await service.priceFor('plan-premium', 'IE')).toMatchObject({
      countryEligibility: ['GB', 'IE'],
    });
  });
});

describe('a plan that is not for sale', () => {
  it('answers null for a plan that does not exist', async () => {
    const { service } = serviceFor(null);

    expect(await service.priceFor('plan-nope')).toBeNull();
  });

  it.each(['draft', 'retired'])('answers null for a %s plan', async (status) => {
    const { service } = serviceFor(plan({ status }));

    expect(await service.priceFor('plan-premium')).toBeNull();
  });

  it('answers null for the audience default, which everybody holds already', async () => {
    const { service } = serviceFor(plan({ isDefault: true, id: 'plan-free' }));

    expect(await service.priceFor('plan-free')).toBeNull();
  });

  it('answers null for a country the plan does not sell in', async () => {
    const { service } = serviceFor(plan({ countryEligibility: ['GB'] }));

    expect(await service.priceFor('plan-premium', 'PT')).toBeNull();
  });

  it('answers null for an unknown country when the plan restricts its countries', async () => {
    // "Somewhere" is not "GB". A caller whose region the edge could not resolve
    // must not be sold a country-restricted plan by default.
    const { service } = serviceFor(plan({ countryEligibility: ['GB'] }));

    expect(await service.priceFor('plan-premium')).toBeNull();
  });

  it.each([null, undefined])(
    'answers null for an active plan whose price is %s',
    async (priceJson) => {
      const { service } = serviceFor(plan({ priceJson }));

      expect(await service.priceFor('plan-premium')).toBeNull();
    },
  );
});
