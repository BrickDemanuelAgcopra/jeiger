/**
 * `CommerceAnalyticsSource` (P89a · the analytics registry; TASK-092f seats):
 * commerce's contribution to the nightly fact table.
 *
 * Over canned answers to its six grouped reads, so what is asserted is the
 * source's own arithmetic and routing — each read's rows become the metric
 * they are named for, the platform total is the sum of its slices, MRR is the
 * units a plan bills times its monthly price, and a plan it cannot price (or
 * a lifetime plan, which is not recurring) contributes no MRR. The SQL runs
 * against PostgreSQL in the analytics integration suite.
 */

import { describe, expect, it, vi } from 'vitest';
import type { AnalyticsFactDraft } from '@jeiger/contracts';

import { CommerceAnalyticsSource } from '../../../src/modules/commerce/analytics/commerce-analytics.source.js';
import { FakePlanPricing, PLUS_PLAN, PREMIUM_PLAN } from './support/commerce-fakes.js';

const LIFETIME = '99999999-2626-4626-8626-262626262626';
const UNPRICED = '88888888-2626-4626-8626-262626262626';

function answers(sql: string): unknown[] {
  if (sql.includes('FROM transactions')) {
    return [
      {
        stream: 'subscription_consumer',
        region: 'GB',
        plan_id: PREMIUM_PLAN,
        surface: 'checkout',
        currency: 'GBP',
        gross: '1000',
        net: '1000',
        refunded: '0',
      },
      {
        stream: 'gifts',
        region: null,
        plan_id: null,
        surface: 'checkout',
        currency: 'GBP',
        gross: '500',
        net: '50',
        refunded: '200',
      },
    ];
  }
  if (sql.includes('FROM gifts')) {
    return [{ business_id: 'b1', currency: 'GBP', value: '2', gmv: '500' }];
  }
  if (sql.includes('WHERE created_at >= $1 AND created_at < $2 GROUP BY plan_id')) {
    return [{ plan_id: PREMIUM_PLAN, value: '3' }];
  }
  if (sql.includes('cancelled_at >= $1')) return [{ plan_id: PREMIUM_PLAN, value: '1' }];
  if (sql.includes('free_grant IS NULL')) {
    return [
      { plan_id: PREMIUM_PLAN, value: '4', units: '4' },
      { plan_id: PLUS_PLAN, value: '2', units: '5' },
      { plan_id: LIFETIME, value: '1', units: '1' },
      { plan_id: UNPRICED, value: '1', units: '1' },
    ];
  }
  if (sql.includes('FROM wallet_ledger')) return [{ kind: 'superswipe', value: '6' }];
  throw new Error(`unexpected SQL: ${sql}`);
}

function build() {
  const query = vi.fn(async (sql: string, _params: readonly unknown[]) => answers(sql));
  const registry = { register: vi.fn() };
  const pricing = new FakePlanPricing()
    .set({ planId: PREMIUM_PLAN, amount: 1_000, currency: 'GBP', interval: 'monthly' })
    .set({ planId: PLUS_PLAN, amount: 12_000, currency: 'GBP', interval: 'annual' })
    .set({ planId: LIFETIME, amount: 50_000, currency: 'GBP', interval: 'lifetime' });
  const source = new CommerceAnalyticsSource(
    registry as never,
    { query } as never,
    pricing as never,
  );
  return { source, query, registry };
}

const platform = (facts: AnalyticsFactDraft[], metric: string, dimKey = '') =>
  facts.filter(
    (fact) => fact.metric === metric && fact.subjectType === 'platform' && fact.dimKey === dimKey,
  );

describe('CommerceAnalyticsSource', () => {
  it('registers under its name and answers through factsFor', async () => {
    const { source, registry } = build();

    source.onModuleInit();

    expect(registry.register).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'commerce', factsFor: expect.any(Function) }),
    );
    const registered = registry.register.mock.calls[0]?.[0] as {
      factsFor: (from: Date, until: Date) => Promise<AnalyticsFactDraft[]>;
    };
    expect(
      await registered.factsFor(new Date('2026-09-01'), new Date('2026-09-02')),
    ).not.toHaveLength(0);
  });

  it('turns each read into its metric, summing slices into the platform total', async () => {
    const { source, query } = build();
    const from = new Date('2026-09-01T00:00:00.000Z');
    const until = new Date('2026-09-02T00:00:00.000Z');

    const facts = await source.factsFor(from, until);

    expect(query.mock.calls.filter((call) => call[1].length === 2)).toHaveLength(5);
    expect(platform(facts, 'revenue.gross').map((fact) => fact.value)).toEqual([1_500]);
    expect(platform(facts, 'revenue.net').map((fact) => fact.value)).toEqual([1_050]);
    expect(platform(facts, 'revenue.refunded').map((fact) => fact.value)).toEqual([200]);
    expect(platform(facts, 'revenue.gross', 'region')).toEqual([
      expect.objectContaining({ dimValue: 'GB', value: 1_000 }),
    ]);
    expect(
      facts.filter((fact) => fact.metric === 'gifts.sold' && fact.subjectType === 'business'),
    ).toContainEqual(expect.objectContaining({ subjectId: 'b1', value: 2 }));
    expect(platform(facts, 'subscriptions.started')[0]?.value).toBe(3);
    expect(platform(facts, 'subscriptions.cancelled')[0]?.value).toBe(1);
    expect(platform(facts, 'subscriptions.active')[0]?.value).toBe(8);
    expect(platform(facts, 'consumables.purchased')[0]?.value).toBe(6);
  });

  it('counts MRR as units times the monthly price, and nothing for lifetime or unpriced plans', async () => {
    const { source } = build();

    const facts = await source.factsFor(new Date('2026-09-01'), new Date('2026-09-02'));

    const byPlan = platform(facts, 'subscriptions.mrr', 'plan');
    expect(byPlan.map((fact) => [fact.dimValue, fact.value])).toEqual([
      [PREMIUM_PLAN, 4_000],
      [PLUS_PLAN, 5_000],
    ]);
  });
});
