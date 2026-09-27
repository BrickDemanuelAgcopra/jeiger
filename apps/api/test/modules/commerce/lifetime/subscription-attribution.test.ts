/**
 * `SubscriptionAttributionService` (TASK-092g · `MON-2`, `MON-5`; ADR-126).
 * Its header's promise is that none of its three jobs can cost a sale: every
 * failure here resolves to "no prompt" or a log line, never a throw. The
 * report's arithmetic — placements ordered by the catalogue, an unknown
 * placement kept rather than dropped, a rate only where something was served —
 * is checked against a `DataSource` that answers canned rows.
 */

import { describe, expect, it } from 'vitest';
import type { AdPlacement } from '@jeiger/contracts';

import {
  AD_PROMPT_METADATA,
  SubscriptionAttributionService,
  adPromptMetadata,
} from '../../../../src/modules/commerce/subscriptions/subscription-attribution.service.js';
import { ALICE, PREMIUM_PLAN } from '../support/commerce-fakes.js';

const SUB = '55555555-9292-4292-8292-929292929201';
const SERVED = new Date('2026-09-10T08:00:00.000Z');
const PROMPT = { promptId: 'prompt-1', placement: 'search' as AdPlacement, servedAt: SERVED };

function harness(options: { prompts?: boolean } = {}) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const dataSource = {
    answer: [] as unknown[],
    fail: null as unknown,
    query: async (sql: string, params: unknown[]) => {
      queries.push({ sql, params });
      if (dataSource.fail !== null) throw dataSource.fail;
      return dataSource.answer;
    },
  };
  const plans = { adFree: true, grantsFeature: async () => plans.adFree };
  const prompts = {
    claimed: PROMPT as typeof PROMPT | null,
    fail: false,
    days: [] as string[],
    impressions: new Map<AdPlacement, number>(),
    claim: async () => {
      if (prompts.fail) throw new Error('ads down');
      return prompts.claimed;
    },
    impressionsByPlacement: async (from: string, to: string) => {
      prompts.days.push(from, to);
      return prompts.impressions;
    },
  };
  const service = new SubscriptionAttributionService(
    dataSource as never,
    plans as never,
    options.prompts === false ? undefined : (prompts as never),
  );
  return { service, dataSource, queries, plans, prompts };
}

describe('resolvePrompt', () => {
  it('keeps a claimed prompt only when the plan bought removes ads', async () => {
    const h = harness();
    expect(await h.service.resolvePrompt(ALICE, PREMIUM_PLAN, 'prompt-1')).toEqual(PROMPT);
    h.plans.adFree = false;
    expect(await h.service.resolvePrompt(ALICE, PREMIUM_PLAN, 'prompt-1')).toBeNull();
  });

  it('is null without an id, without the ads module, or when the claim fails or finds nothing', async () => {
    const h = harness();
    expect(await h.service.resolvePrompt(ALICE, PREMIUM_PLAN, null)).toBeNull();
    expect(await h.service.resolvePrompt(ALICE, PREMIUM_PLAN, undefined)).toBeNull();
    expect(
      await harness({ prompts: false }).service.resolvePrompt(ALICE, PREMIUM_PLAN, 'prompt-1'),
    ).toBeNull();
    h.prompts.claimed = null;
    expect(await h.service.resolvePrompt(ALICE, PREMIUM_PLAN, 'prompt-1')).toBeNull();
    h.prompts.fail = true;
    expect(await h.service.resolvePrompt(ALICE, PREMIUM_PLAN, 'prompt-1')).toBeNull();
  });
});

describe('record', () => {
  it('writes the surface and the prompt once per subscription', async () => {
    const h = harness();
    await h.service.record(SUB, { surface: 'checkout', prompt: PROMPT });
    await h.service.record(SUB, { surface: 'search', prompt: null });

    expect(h.queries[0]?.sql).toContain('ON CONFLICT (subscription_id) DO NOTHING');
    expect(h.queries[0]?.params).toEqual([SUB, 'checkout', 'prompt-1', 'search', SERVED]);
    expect(h.queries[1]?.params).toEqual([SUB, 'search', null, null, null]);
  });

  it('logs rather than raises when the write fails', async () => {
    const h = harness();
    h.dataSource.fail = 'not an error';
    await expect(
      h.service.record(SUB, { surface: 'checkout', prompt: null }),
    ).resolves.toBeUndefined();
  });
});

describe('checkoutOf', () => {
  it('answers the recorded surface and prompt', async () => {
    const h = harness();
    h.dataSource.answer = [
      {
        surface: 'checkout',
        ad_prompt_id: 'prompt-1',
        ad_placement: 'search',
        ad_served_at: SERVED,
      },
    ];
    expect(await h.service.checkoutOf(SUB)).toEqual({ surface: 'checkout', prompt: PROMPT });
  });

  it('answers no prompt when any of its three columns is missing', async () => {
    for (const row of [
      { ad_prompt_id: null, ad_placement: 'search', ad_served_at: SERVED },
      { ad_prompt_id: 'p', ad_placement: null, ad_served_at: SERVED },
      { ad_prompt_id: 'p', ad_placement: 'search', ad_served_at: null },
    ]) {
      const h = harness();
      h.dataSource.answer = [{ surface: 'checkout', ...row }];
      // oxlint-disable-next-line no-await-in-loop -- one harness per case.
      expect(await h.service.checkoutOf(SUB)).toEqual({ surface: 'checkout', prompt: null });
    }
  });

  it('is null when nothing was recorded or the read fails', async () => {
    const h = harness();
    expect(await h.service.checkoutOf(SUB)).toBeNull();
    h.dataSource.fail = new Error('db down');
    expect(await h.service.checkoutOf(SUB)).toBeNull();
  });
});

describe('conversions', () => {
  const window = {
    from: new Date('2026-09-01T00:00:00.000Z'),
    to: new Date('2026-09-08T00:00:00.000Z'),
  };

  it('divides the ledger’s upgrades by the impressions, per placement in catalogue order', async () => {
    const h = harness();
    h.prompts.impressions = new Map<AdPlacement, number>([
      ['search', 200],
      ['home_masonry', 1_000],
      ['event_page', 0],
    ]);
    h.dataSource.answer = [
      { placement: 'search', currency: 'USD', conversions: '2', amount: '2000' },
      { placement: 'search', currency: 'GBP', conversions: '1', amount: '800' },
      { placement: 'home_masonry', currency: 'USD', conversions: '5', amount: '5000' },
      { placement: 'retired_slot', currency: 'USD', conversions: '1', amount: '1000' },
    ];

    const report = await h.service.conversions(window);

    expect(h.prompts.days).toEqual(['2026-09-01', '2026-09-07']);
    expect(h.queries[0]?.sql).toContain(`'${AD_PROMPT_METADATA.id}'`);
    expect(report.from).toBe(window.from.toISOString());
    expect(report.placements.map((row) => row.placement)).toEqual([
      'home_masonry',
      'search',
      'event_page',
      'unknown',
    ]);
    expect(report.placements[1]).toEqual({
      placement: 'search',
      impressions: 200,
      conversions: 3,
      rate: 3 / 200,
      revenue: [
        { currency: 'USD', amount: 2000 },
        { currency: 'GBP', amount: 800 },
      ],
    });
    expect(report.placements[2]).toMatchObject({ conversions: 0, rate: null });
    expect(report.placements[3]).toMatchObject({ impressions: 0, conversions: 1, rate: null });
    expect(report.totals).toEqual({ impressions: 1_200, conversions: 9, rate: 9 / 1_200 });
  });

  it('counts no impressions without the ads module, and handles an empty window', async () => {
    const h = harness({ prompts: false });
    h.dataSource.answer = [
      { placement: 'search', currency: 'USD', conversions: '1', amount: '100' },
    ];
    const report = await h.service.conversions({ from: window.from, to: window.from });
    expect(report.placements).toEqual([
      {
        placement: 'search',
        impressions: 0,
        conversions: 1,
        rate: null,
        revenue: [{ currency: 'USD', amount: 100 }],
      },
    ]);
    expect(report.totals.rate).toBeNull();
  });
});

describe('adPromptMetadata', () => {
  it('is empty without a prompt and names id and placement with one', () => {
    expect(adPromptMetadata(null)).toEqual({});
    expect(adPromptMetadata(PROMPT)).toEqual({
      [AD_PROMPT_METADATA.id]: 'prompt-1',
      [AD_PROMPT_METADATA.placement]: 'search',
    });
  });
});
