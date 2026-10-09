/**
 * The analytics presentation helpers (`analytics-presentation.ts`): what every
 * dashboard and both beacons must agree about (P89 · TASK-089b).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  ANALYTICS_BATCH_MAX,
  ANALYTICS_DASHBOARDS,
  ANALYTICS_DEFAULT_RANGE_PRESET,
  ANALYTICS_QUEUE_MAX,
  ANALYTICS_RANGE_PRESETS,
  ANALYTICS_RATIO_FORMATS,
  ANALYTICS_RATIOS,
  AnalyticsBatchSchema,
  AnalyticsBeaconQueue,
  analyticsCoverageGaps,
  analyticsDaysBetween,
  analyticsMetric,
  analyticsMetricGroupOf,
  analyticsRangeOf,
  analyticsRangePresetOf,
  analyticsRatioFormat,
  analyticsSeriesPeak,
  formatAnalyticsFigure,
  formatAnalyticsTotal,
  groupAnalyticsSeries,
  TRAFFIC_SOURCE_PARAM,
  TRAFFIC_SOURCES,
  trafficSourceOf,
  withTrafficSource,
  type AnalyticsMetricSeries,
} from '../src/index.js';

const BUSINESS = '8a3c1f0e-4b7d-4c2a-9e1f-0a1b2c3d4e5f';
const PRODUCT = '1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b';

function series(overrides: Partial<AnalyticsMetricSeries> = {}): AnalyticsMetricSeries {
  return {
    metric: 'business.page_view',
    label: 'Page views',
    unit: 'count',
    aggregate: 'sum',
    currency: null,
    total: 12,
    series: [
      { date: '2026-09-01', value: 5 },
      { date: '2026-09-02', value: null },
      { date: '2026-09-03', value: 7 },
    ],
    ...overrides,
  };
}

function moneyAt(value: number, currency: string, unit?: 'minor' | 'micros'): string | null {
  return formatAnalyticsFigure({
    value,
    format: 'money',
    currency,
    locale: 'en-US',
    ...(unit === undefined ? {} : { unit }),
  });
}

describe('ranges', () => {
  it('reads a preset from ?days= and defaults anything else', () => {
    for (const preset of ANALYTICS_RANGE_PRESETS) {
      expect(analyticsRangePresetOf(String(preset))).toBe(preset);
    }
    for (const junk of [undefined, '', '31', ['7', '30'], 7, 'NaN']) {
      expect(analyticsRangePresetOf(junk)).toBe(ANALYTICS_DEFAULT_RANGE_PRESET);
    }
  });

  it('ends yesterday in UTC and covers exactly the preset', () => {
    fc.assert(
      fc.property(
        fc.date({ min: new Date('2000-01-01'), max: new Date('2100-01-01'), noInvalidDate: true }),
        fc.constantFrom(...ANALYTICS_RANGE_PRESETS),
        (now, preset) => {
          const { from, to } = analyticsRangeOf(preset, now);
          const today = now.toISOString().slice(0, 10);
          expect(to < today).toBe(true);
          expect(analyticsDaysBetween(to, today)).toHaveLength(2);
          expect(analyticsDaysBetween(from, to)).toHaveLength(preset);
        },
      ),
    );
  });

  it('agrees with the API default: 30 days ending yesterday', () => {
    expect(analyticsRangeOf(30, new Date('2026-09-25T00:30:00Z'))).toEqual({
      from: '2026-08-26',
      to: '2026-09-24',
    });
  });
});

describe('figures', () => {
  it('gives every catalogued ratio a format, and names no ratio that does not exist', () => {
    const ratios = ANALYTICS_RATIOS.map((ratio) => ratio.key).toSorted();
    expect(Object.keys(ANALYTICS_RATIO_FORMATS).toSorted()).toEqual(ratios);
  });

  it('writes money ratios only over money numerators', () => {
    for (const ratio of ANALYTICS_RATIOS) {
      const numerator = analyticsMetric(ratio.numerator);
      expect(numerator, ratio.key).toBeDefined();
      const money = numerator?.unit === 'minor' || numerator?.unit === 'micros';
      expect(analyticsRatioFormat(ratio.key) === 'money', ratio.key).toBe(
        money && ratio.key !== 'revenue.take_rate',
      );
    }
  });

  it('never turns an unmeasured figure into a number', () => {
    for (const format of ['count', 'money', 'percent', 'minutes'] as const) {
      expect(formatAnalyticsFigure({ value: null, format, currency: 'USD', locale: 'en' })).toBe(
        null,
      );
      expect(
        formatAnalyticsFigure({ value: Number.NaN, format, currency: null, locale: 'en' }),
      ).toBe(null);
    }
  });

  it('writes a measured zero as zero', () => {
    expect(formatAnalyticsFigure({ value: 0, format: 'count', currency: null, locale: 'en' })).toBe(
      '0',
    );
    expect(
      formatAnalyticsFigure({ value: 0, format: 'percent', currency: null, locale: 'en' }),
    ).toBe('0%');
  });

  it('divides money by the currency’s own exponent', () => {
    expect(moneyAt(4800, 'USD')).toBe('$48.00');
    expect(moneyAt(4800, 'JPY')).toBe('¥4,800');
    expect(moneyAt(2_500_000, 'USD', 'micros')).toBe('$2.50');
    // Money nobody was charged in has no currency to write it in.
    expect(formatAnalyticsFigure({ value: 0, format: 'money', currency: null, locale: 'en' })).toBe(
      '0',
    );
  });

  it('writes a rate as a percentage and response time in minutes', () => {
    expect(
      formatAnalyticsFigure({ value: 0.1234, format: 'percent', currency: null, locale: 'en' }),
    ).toBe('12.3%');
    expect(
      formatAnalyticsFigure({ value: 42.26, format: 'minutes', currency: null, locale: 'en' }),
    ).toBe('42.3 min');
  });

  it('writes a total by its unit, and a null total as null', () => {
    expect(formatAnalyticsTotal(series(), 'en')).toBe('12');
    expect(formatAnalyticsTotal(series({ total: null }), 'en')).toBeNull();
    expect(
      formatAnalyticsTotal(
        series({ metric: 'ads.spend', unit: 'minor', currency: 'GBP', total: 1999 }),
        'en-GB',
      ),
    ).toBe('£19.99');
  });
});

describe('sections and gaps', () => {
  it('groups by namespace in catalogue order', () => {
    expect(analyticsMetricGroupOf('ads.clicks')).toBe('ads');
    expect(analyticsMetricGroupOf('dating_funnel.liked')).toBe('dating_funnel');
    const groups = groupAnalyticsSeries(
      ANALYTICS_DASHBOARDS.business.metrics.map((metric) => series({ metric })),
    );
    expect(groups.map((group) => group.group)).toEqual([
      'business',
      'ads',
      'services',
      'restaurant',
      'receptionist',
      'social',
      'reviews',
      'product',
      'gifts',
    ]);
    expect(groups.flatMap((group) => group.series.map((entry) => entry.metric))).toEqual(
      ANALYTICS_DASHBOARDS.business.metrics,
    );
  });

  it('names only the sources with a missing day, and says when one answered for none', () => {
    const gaps = analyticsCoverageGaps({
      from: '2026-09-01',
      to: '2026-09-03',
      coverage: [
        { source: 'events', missing: [] },
        { source: 'ads', missing: ['2026-09-02'] },
        { source: 'services', missing: ['2026-09-01', '2026-09-02', '2026-09-03'] },
      ],
    });
    expect(gaps).toEqual([
      { source: 'ads', missing: 1, none: false },
      { source: 'services', missing: 3, none: true },
    ]);
  });

  it('peaks over measured days only', () => {
    expect(analyticsSeriesPeak(series())).toBe(7);
    expect(
      analyticsSeriesPeak(series({ series: [{ date: '2026-09-01', value: null }] })),
    ).toBeNull();
  });
});

describe('traffic sources', () => {
  it('appends ?via= before a fragment and keeps an existing query', () => {
    expect(withTrafficSource('/biz/nori', 'search')).toBe('/biz/nori?via=search');
    expect(withTrafficSource('/biz/nori/products#ramen', 'feed')).toBe(
      '/biz/nori/products?via=feed#ramen',
    );
    expect(withTrafficSource('/biz/nori?tab=hours', 'map')).toBe('/biz/nori?tab=hours&via=map');
    expect(withTrafficSource('/biz/nori?via=search&x=1', 'ad')).toBe('/biz/nori?via=ad&x=1');
  });

  it('round-trips every source through a URL', () => {
    for (const source of TRAFFIC_SOURCES) {
      const url = new URL(withTrafficSource('/biz/nori#top', source), 'https://jeiger.com');
      expect(trafficSourceOf(url.searchParams.get(TRAFFIC_SOURCE_PARAM), false)).toBe(source);
    }
  });

  it('falls back to other from a JEIGER page and direct from anywhere else', () => {
    for (const junk of [null, undefined, '', 'https://evil.example', ['search']]) {
      expect(trafficSourceOf(junk, true)).toBe('other');
      expect(trafficSourceOf(junk, false)).toBe('direct');
    }
  });
});

describe('the beacon queue', () => {
  it('counts a view once per subject until the views are reset, and every click', () => {
    const queue = new AnalyticsBeaconQueue();
    expect(queue.record({ type: 'business.page_view', entityId: BUSINESS, source: 'search' })).toBe(
      true,
    );
    expect(queue.record({ type: 'business.page_view', entityId: BUSINESS })).toBe(false);
    expect(queue.record({ type: 'business.call_click', entityId: BUSINESS })).toBe(true);
    expect(queue.record({ type: 'business.call_click', entityId: BUSINESS })).toBe(true);
    expect(queue.record({ type: 'product.view', entityId: PRODUCT })).toBe(true);
    queue.resetViews();
    expect(queue.record({ type: 'business.page_view', entityId: BUSINESS })).toBe(true);
    expect(queue.size).toBe(5);
  });

  it('drops what the server would refuse', () => {
    const queue = new AnalyticsBeaconQueue();
    // @ts-expect-error — an event type the catalogue does not list
    expect(queue.record({ type: 'business.order', entityId: BUSINESS })).toBe(false);
    expect(queue.record({ type: 'product.view', entityId: 'not-a-uuid' })).toBe(false);
    // @ts-expect-error — a source that is not a TrafficSource
    expect(queue.record({ type: 'product.view', entityId: PRODUCT, source: 'google' })).toBe(false);
    expect(queue.size).toBe(0);
    expect(queue.drain()).toEqual([]);
  });

  it('drains into batches the server accepts, bounded, and empties', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: ANALYTICS_QUEUE_MAX * 2 }), (clicks) => {
        const queue = new AnalyticsBeaconQueue();
        for (let index = 0; index < clicks; index += 1) {
          queue.record({ type: 'business.website_click', entityId: BUSINESS });
        }
        const batches = queue.drain();
        const kept = Math.min(clicks, ANALYTICS_QUEUE_MAX);
        expect(batches.flatMap((batch) => batch.events)).toHaveLength(kept);
        for (const batch of batches) {
          expect(AnalyticsBatchSchema.safeParse(batch).success).toBe(true);
          expect(batch.events.length).toBeLessThanOrEqual(ANALYTICS_BATCH_MAX);
        }
        expect(queue.size).toBe(0);
      }),
    );
  });

  it('puts a failed send back in front of what arrived since', () => {
    const queue = new AnalyticsBeaconQueue();
    queue.record({ type: 'business.call_click', entityId: BUSINESS });
    const sent = queue.drain();
    queue.record({ type: 'business.website_click', entityId: BUSINESS });
    queue.restore(sent);
    expect(queue.drain()[0]?.events.map((event) => event.type)).toEqual([
      'business.call_click',
      'business.website_click',
    ]);
  });
});
