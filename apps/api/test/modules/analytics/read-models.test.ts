/* oxlint-disable no-await-in-loop -- each source's facts replace the last in order. */
/**
 * The read models (P89 · `ANA-1`, `HOME-6`, `CS-9`, `MON-5`) — one query test
 * per dashboard, against the in-memory store the rollup tests use.
 *
 * Each dashboard is read for the subject its route resolves, and the test
 * asserts the four things a screen relies on: a measured day with no rows is
 * zero and an unmeasured one is `null` (with the source named in `coverage`),
 * money stays in its currency, ratios divide what the totals say, and the
 * slices and hour-of-day histograms come from the facts that exist. The range
 * rules are the last block: yesterday by default, never the future, never
 * longer than `analytics.max_range_days`.
 */

import {
  ADMIN_ANALYTICS_DASHBOARDS,
  ANALYTICS_DASHBOARDS,
  AnalyticsDashboardResponseSchema,
  AnalyticsTopResponseSchema,
  analyticsFactsOf,
  analyticsMetric,
  type AnalyticsDashboardName,
  type AnalyticsDashboardResponse,
  type AnalyticsFactDraft,
  type AnalyticsSourceName,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  AnalyticsRangeError,
  AnalyticsReadService,
} from '../../../src/modules/analytics/read/analytics-read.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { FakeConfigStore } from '../entitlement/support/fakes.js';
import { FakeFactStore } from './support/fake-fact-store.js';

const BIZ = '00000000-0000-4000-8000-0000000000b1';
const OTHER_BIZ = '00000000-0000-4000-8000-0000000000b2';
const GROUP = '00000000-0000-4000-8000-0000000000c1';
const NOW = new Date('2026-09-23T10:00:00.000Z');
const D1 = new Date('2026-09-21T00:00:00.000Z');
const D2 = new Date('2026-09-22T00:00:00.000Z');

async function write(
  store: FakeFactStore,
  source: AnalyticsSourceName,
  day: Date,
  facts: readonly AnalyticsFactDraft[],
  grain: 'day' | 'hour' = 'day',
): Promise<void> {
  const others = store.rows.filter(
    (row) =>
      row.source === source && row.grain === grain && row.bucketStart.getTime() === day.getTime(),
  );
  await store.replace({ grain, bucketStart: day, source }, [...others, ...facts], NOW);
}

function harness() {
  const store = new FakeFactStore();
  const config = new FakeConfigStore();
  const service = new AnalyticsReadService(store.asStore(), config as unknown as ConfigStore);
  return { store, config, service };
}

const range = { from: '2026-09-21', to: '2026-09-22' };

describe('the business dashboard', () => {
  it('reads one business, zero on a measured empty day and null on an unmeasured one', async () => {
    const { store, service } = harness();
    await write(
      store,
      'restaurant',
      D1,
      analyticsFactsOf('restaurant.reservations', [
        { subjects: { business: BIZ }, dims: { source: 'app' }, value: 3 },
        { subjects: { business: BIZ }, dims: { source: 'link' }, value: 1 },
        { subjects: { business: OTHER_BIZ }, dims: { source: 'app' }, value: 50 },
      ]),
    );
    await write(store, 'restaurant', D2, []);

    const view = await service.dashboard('business', BIZ, range, NOW);
    expect(AnalyticsDashboardResponseSchema.parse(view)).toEqual(view);
    expect(view.subject).toEqual({ type: 'business', id: BIZ });

    const reservations = view.metrics.find((metric) => metric.metric === 'restaurant.reservations');
    expect(reservations?.series).toEqual([
      { date: '2026-09-21', value: 4 },
      { date: '2026-09-22', value: 0 },
    ]);
    expect(reservations?.total).toBe(4);

    const views = view.metrics.find((metric) => metric.metric === 'business.page_view');
    expect(views?.total).toBeNull();
    expect(views?.series.every((point) => point.value === null)).toBe(true);
    expect(view.coverage.find((entry) => entry.source === 'events')?.missing).toEqual([
      '2026-09-21',
      '2026-09-22',
    ]);
    expect(view.coverage.find((entry) => entry.source === 'restaurant')?.missing).toEqual([]);

    expect(
      view.breakdowns.find((entry) => entry.metric === 'restaurant.reservations')?.rows,
    ).toEqual([
      { value: 'app', total: 3 },
      { value: 'link', total: 1 },
    ]);
  });

  it('divides what the totals say, per currency, and null where it cannot', async () => {
    const { store, service } = harness();
    await write(store, 'ads', D1, [
      ...analyticsFactsOf('ads.clicks', [{ subjects: { business: BIZ }, value: 10 }]),
      ...analyticsFactsOf('ads.impressions', [{ subjects: { business: BIZ }, value: 200 }]),
      ...analyticsFactsOf('ads.spend', [
        { subjects: { business: BIZ }, currency: 'GBP', value: 500 },
        { subjects: { business: BIZ }, currency: 'EUR', value: 30 },
      ]),
    ]);
    await write(store, 'services', D1, []);

    const view = await service.dashboard('business', BIZ, range, NOW);
    const ratio = (key: string, currency: string | null = null) =>
      view.ratios.find((entry) => entry.ratio === key && entry.currency === currency)?.value;
    expect(ratio('ads.ctr')).toBe(0.05);
    expect(ratio('ads.cpc', 'EUR')).toBe(3);
    expect(ratio('ads.cpc', 'GBP')).toBe(50);
    expect(ratio('services.response_rate')).toBeNull();
    expect(
      view.metrics
        .filter((metric) => metric.metric === 'ads.spend')
        .map((metric) => metric.currency),
    ).toEqual(['EUR', 'GBP']);
  });

  it('draws the hour of day from the stream’s hour rows', async () => {
    const { store, service } = harness();
    await write(
      store,
      'events',
      new Date('2026-09-21T18:00:00.000Z'),
      analyticsFactsOf('business.page_view', [{ subjects: { business: BIZ }, value: 6 }]),
      'hour',
    );
    await write(
      store,
      'events',
      new Date('2026-09-22T18:00:00.000Z'),
      analyticsFactsOf('business.page_view', [{ subjects: { business: BIZ }, value: 1 }]),
      'hour',
    );
    const view = await service.dashboard('business', BIZ, range, NOW);
    const hours = view.hourOfDay.find((entry) => entry.metric === 'business.page_view')?.hours;
    expect(hours?.[18]).toBe(7);
    expect(hours?.reduce((sum, value) => sum + value, 0)).toBe(7);
  });
});

describe('the organizer dashboard', () => {
  it('reads one group, a level as its last measured day, and the no-show rate', async () => {
    const { store, service } = harness();
    await write(
      store,
      'group',
      D1,
      analyticsFactsOf('group.members', [{ subjects: { group: GROUP }, value: 40 }]),
    );
    await write(
      store,
      'group',
      D2,
      analyticsFactsOf('group.members', [{ subjects: { group: GROUP }, value: 42 }]),
    );
    await write(store, 'rsvp', D1, [
      ...analyticsFactsOf('rsvp.check_ins', [{ subjects: { group: GROUP }, value: 9 }]),
      ...analyticsFactsOf('rsvp.no_shows', [{ subjects: { group: GROUP }, value: 3 }]),
    ]);

    const view = await service.dashboard('organizer', GROUP, range, NOW);
    expect(view.subject).toEqual({ type: 'group', id: GROUP });
    expect(view.metrics.find((metric) => metric.metric === 'group.members')?.total).toBe(42);
    expect(view.ratios.find((entry) => entry.ratio === 'rsvp.no_show_rate')?.value).toBe(0.25);
  });
});

/** One fact for every metric of a dashboard, so every admin read has something to find. */
async function seedPlatform(store: FakeFactStore, name: AnalyticsDashboardName): Promise<void> {
  const bySource = new Map<AnalyticsSourceName, AnalyticsFactDraft[]>();
  for (const key of ANALYTICS_DASHBOARDS[name].metrics) {
    const definition = analyticsMetric(key)!;
    const facts = analyticsFactsOf(key, [
      {
        dims: Object.fromEntries(definition.dimensions.map((dimension) => [dimension, 'x'])),
        currency: 'GBP',
        value: 2,
      },
    ]);
    bySource.set(definition.source, [...(bySource.get(definition.source) ?? []), ...facts]);
  }
  for (const [source, facts] of bySource) await write(store, source, D1, facts);
}

const reviews = (view: AnalyticsDashboardResponse) =>
  view.metrics.find((metric) => metric.metric === 'reviews.created')?.total;

describe('§40’s dashboards', () => {
  it.each(ADMIN_ANALYTICS_DASHBOARDS)('%s reads the platform and parses', async (name) => {
    const { store, service } = harness();
    await seedPlatform(store, name);
    const view = await service.dashboard(name, null, range, NOW);

    expect(AnalyticsDashboardResponseSchema.parse(view)).toEqual(view);
    expect(view.subject).toEqual({ type: 'platform', id: null });
    for (const key of ANALYTICS_DASHBOARDS[name].metrics) {
      const series = view.metrics.filter((metric) => metric.metric === key);
      expect(series.length, key).toBeGreaterThan(0);
      expect(series[0]?.series[0]?.value, key).toBe(2);
    }
    for (const breakdown of ANALYTICS_DASHBOARDS[name].breakdowns) {
      const slice = view.breakdowns.find(
        (entry) => entry.metric === breakdown.metric && entry.dimension === breakdown.dimension,
      );
      expect(slice?.rows, `${breakdown.metric} by ${breakdown.dimension}`).toEqual([
        { value: 'x', total: 2 },
      ]);
    }
  });

  it('reads Revenue’s ratios in the currency they were earned in', async () => {
    const { store, service } = harness();
    await write(store, 'commerce', D1, [
      ...analyticsFactsOf('revenue.gross', [{ currency: 'GBP', value: 1000 }]),
      ...analyticsFactsOf('revenue.net', [{ currency: 'GBP', value: 100 }]),
      ...analyticsFactsOf('subscriptions.mrr', [{ currency: 'GBP', value: 250 }]),
      ...analyticsFactsOf('subscriptions.active', [{ value: 5 }]),
      ...analyticsFactsOf('subscriptions.cancelled', [{ value: 1 }]),
    ]);
    await write(store, 'active_users', D1, analyticsFactsOf('users.mau', [{ value: 50 }]));
    const view = await service.dashboard('revenue', null, range, NOW);
    const ratio = (key: string) => view.ratios.find((entry) => entry.ratio === key);
    expect(ratio('revenue.take_rate')).toEqual(
      expect.objectContaining({ currency: 'GBP', value: 0.1 }),
    );
    expect(ratio('subscriptions.arr')).toEqual(
      expect.objectContaining({ currency: 'GBP', value: 3000 }),
    );
    expect(ratio('subscriptions.arpu')).toEqual(
      expect.objectContaining({ currency: 'GBP', value: 5 }),
    );
    expect(ratio('subscriptions.churn_rate')?.value).toBe(0.2);
  });

  it('reads admin-business for one business when named', async () => {
    const { store, service } = harness();
    await write(store, 'content', D1, [
      ...analyticsFactsOf('reviews.created', [
        { subjects: { business: BIZ }, dims: { type: 'business' }, value: 2 },
        { subjects: { business: OTHER_BIZ }, dims: { type: 'business' }, value: 5 },
      ]),
    ]);
    const one = await service.dashboard('admin-business', BIZ, range, NOW);
    const all = await service.dashboard('admin-business', null, range, NOW);
    expect(reviews(one)).toBe(2);
    expect(reviews(all)).toBe(7);
  });

  it('ranks the subjects that led a metric, and refuses a level', async () => {
    const { store, service } = harness();
    await write(store, 'business', D1, [
      ...analyticsFactsOf('product.likes', [
        { subjects: { business: BIZ, product: GROUP }, value: 3 },
        { subjects: { business: OTHER_BIZ, product: OTHER_BIZ }, value: 9 },
      ]),
    ]);
    const top = await service.top(
      { metric: 'product.likes', subjectType: 'business', limit: 5, ...range },
      NOW,
    );
    expect(AnalyticsTopResponseSchema.parse(top)).toEqual(top);
    expect(top.items.map((item) => [item.subjectId, item.total])).toEqual([
      [OTHER_BIZ, 9],
      [BIZ, 3],
    ]);
    await expect(
      service.top({ metric: 'group.members', subjectType: 'group', limit: 5 }, NOW),
    ).rejects.toThrow('a level');
    await expect(
      service.top({ metric: 'search.query', subjectType: 'business', limit: 5 }, NOW),
    ).rejects.toThrow('not counted per business');
  });
});

describe('ranges', () => {
  it('defaults to the thirty days ending yesterday', async () => {
    const { service } = harness();
    const view = await service.dashboard('organizer', GROUP, {}, NOW);
    expect([view.from, view.to]).toEqual(['2026-08-24', '2026-09-22']);
  });

  it('refuses a backwards, future or too-long range', async () => {
    const { service, config } = harness();
    await expect(
      service.dashboard('organizer', GROUP, { from: '2026-09-22', to: '2026-09-21' }, NOW),
    ).rejects.toBeInstanceOf(AnalyticsRangeError);
    await expect(service.dashboard('organizer', GROUP, { to: '2026-09-24' }, NOW)).rejects.toThrow(
      'future',
    );
    config.overrides.set('analytics.max_range_days', 7);
    await expect(
      service.dashboard('organizer', GROUP, { from: '2026-09-01', to: '2026-09-22' }, NOW),
    ).rejects.toThrow('at most 7 days');
  });

  it('exports the series as an inert CSV', async () => {
    const { store, service } = harness();
    await write(
      store,
      'group',
      D1,
      analyticsFactsOf('group.members', [{ subjects: { group: GROUP }, value: 40 }]),
    );
    const csv = await service.csv('organizer', GROUP, range, NOW);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('"date","metric","label","unit","currency","value"');
    expect(lines).toContain('"2026-09-21","group.members","Members","count","","40"');
    expect(lines).toContain('"2026-09-22","group.members","Members","count","",""');
  });
});
