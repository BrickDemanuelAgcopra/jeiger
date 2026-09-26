/**
 * The finance read models — `MON-5`, feature map §28's last row
 * (P26 · TASK-026).
 *
 * The SQL is exercised against a real PostgreSQL in the integration suite. What
 * this file asserts is the arithmetic that is *not* SQL, and it is the half
 * where a marketplace's revenue figures go wrong:
 *
 * - **MRR is normalised to a month**, so a January of annual renewals does not
 *   look like a twelve-fold month;
 * - **a lifetime plan contributes nothing to MRR**, because it is not recurring
 *   revenue and counting it would inflate the figure permanently;
 * - **a trial counts and a `past_due` subscription does not**, which is the
 *   convention every SaaS metric uses and the one an operator will assume.
 */

import { describe, expect, it, vi } from 'vitest';

import { FinanceReadModelService } from '../../../src/modules/commerce/finance/finance-read-model.service.js';
import type { BillingSubscriptionRow } from '../../../src/modules/commerce/entities/billing.entity.js';
import { ALICE, FakePlanPricing, PLUS_PLAN, PREMIUM_PLAN } from './support/commerce-fakes.js';

const ANNUAL_PLAN = '33333333-2626-4626-8626-262626262626';
const LIFETIME_PLAN = '44444444-2626-4626-8626-262626262626';
const WEEKLY_PLAN = '55555555-2626-4626-8626-262626262626';
const GBP_PLAN = '66666666-2626-4626-8626-262626262626';

function subscription(
  planId: string,
  status = 'active',
  extra: Partial<BillingSubscriptionRow> = {},
): BillingSubscriptionRow {
  return {
    id: `row-${planId}`,
    userId: ALICE,
    planId,
    status,
    // TASK-092f · the database defaults.
    quantity: 1,
    freeGrant: null,
    ...extra,
  } as unknown as BillingSubscriptionRow;
}

function build(live: BillingSubscriptionRow[]) {
  const pricing = new FakePlanPricing()
    .set({ planId: PREMIUM_PLAN, interval: 'monthly', amount: 1_000 })
    .set({ planId: PLUS_PLAN, interval: 'monthly', amount: 400 })
    .set({ planId: ANNUAL_PLAN, interval: 'annual', amount: 12_000 })
    .set({ planId: LIFETIME_PLAN, interval: 'lifetime', amount: 50_000 })
    .set({ planId: WEEKLY_PLAN, interval: 'weekly', amount: 200 })
    .set({ planId: GBP_PLAN, interval: 'monthly', amount: 800, currency: 'GBP' });

  const subscriptions = {
    listLive: vi.fn(async () => live),
    dueForRetry: vi.fn(async () => []),
  };

  const service = new FinanceReadModelService(
    {} as never,
    {} as never,
    subscriptions as never,
    {} as never,
    pricing,
  );

  return { service, pricing, subscriptions };
}

describe('recurringRevenue', () => {
  it('normalises every cadence to a month', async () => {
    // £120/year is £10/month, not £120. Mixing cadences without normalising is
    // how a January of annual renewals looks like a twelve-fold month.
    const { service } = build([subscription(PREMIUM_PLAN), subscription(ANNUAL_PLAN)]);

    const [usd] = await service.recurringRevenue();
    expect(usd?.mrr).toBe(2_000);
    expect(usd?.arr).toBe(24_000);
    expect(usd?.subscriptions).toBe(2);
  });

  it('counts a weekly plan at 52/12, not at four weeks to the month', async () => {
    // The 4× convention understates weekly plans by 8%.
    const { service } = build([subscription(WEEKLY_PLAN)]);
    const [usd] = await service.recurringRevenue();
    expect(usd?.mrr).toBe(Math.round((200 * 52) / 12));
  });

  it('counts a lifetime plan as zero recurring revenue', async () => {
    // `PLAN-1`'s lifetime tier would otherwise inflate MRR permanently. It
    // appears in `gross` on the day it is sold, like any other one-off.
    const { service } = build([subscription(LIFETIME_PLAN)]);
    expect(await service.recurringRevenue()).toEqual([]);
  });

  it('counts a trial and not a past-due subscription', async () => {
    // `listLive` is `trialing | active | grace`. A trial will bill unless it is
    // cancelled; a `past_due` subscription has already failed to.
    const { service, subscriptions } = build([subscription(PREMIUM_PLAN, 'trialing')]);
    const [usd] = await service.recurringRevenue();

    expect(usd?.mrr).toBe(1_000);
    expect(subscriptions.listLive).toHaveBeenCalledOnce();
  });

  it('bills a per-group row at its quantity and a free row at nothing (TASK-092f)', async () => {
    const { service } = build([
      subscription(PREMIUM_PLAN, 'active', { quantity: 3 }),
      subscription(PLUS_PLAN, 'active', { freeGrant: 'first_time_organizer' }),
    ]);
    const [usd] = await service.recurringRevenue();
    // 3 × 1,000 + 0: the free row is a subscription that bills nothing.
    expect(usd?.mrr).toBe(3_000);
    expect(usd?.subscriptions).toBe(2);
  });

  it('reports one bucket per currency rather than adding them together', async () => {
    // Adding $10 to £8 and calling it 18 of something is the other way a
    // revenue figure goes wrong.
    const { service } = build([subscription(PREMIUM_PLAN), subscription(GBP_PLAN)]);
    const buckets = await service.recurringRevenue();

    expect(buckets).toHaveLength(2);
    expect(buckets.find((bucket) => bucket.currency === 'GBP')?.mrr).toBe(800);
    expect(buckets.find((bucket) => bucket.currency === 'USD')?.mrr).toBe(1_000);
  });

  it('skips a subscription whose plan cannot be priced rather than counting zero', async () => {
    // A plan that was retired out from under a subscriber is a data question,
    // not a subscriber worth nothing.
    const { service } = build([subscription('77777777-2626-4626-8626-262626262626')]);
    expect(await service.recurringRevenue()).toEqual([]);
  });
});
