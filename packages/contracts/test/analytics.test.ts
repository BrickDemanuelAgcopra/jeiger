/**
 * The analytics catalogue and arithmetic (P89 · `ANA-1`, `HOME-6`, `CS-9`, `MON-5`).
 *
 * The catalogue is checked against itself (every dashboard, ratio and
 * breakdown names a metric that exists and can be answered for that subject),
 * and the arithmetic is property-tested against naive references: a rollup
 * counts every row exactly once per subject, a summary never turns "not
 * measured" into zero, and a ratio is `null` whenever it would divide by zero.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  ADMIN_ANALYTICS_DASHBOARDS,
  ANALYTICS_BATCH_MAX,
  ANALYTICS_DASHBOARDS,
  ANALYTICS_METRICS,
  ANALYTICS_RATIOS,
  ANALYTICS_SOURCES,
  ANALYTICS_STREAM_EVENT_TYPES,
  AnalyticsBatchSchema,
  analyticsDaysBetween,
  analyticsFactsOf,
  analyticsMetric,
  buildAnalyticsBatch,
  CLIENT_ANALYTICS_EVENTS,
  computeRatios,
  hourOfDayHistogram,
  isMoneyUnit,
  metricsOfSource,
  rollupEventRows,
  sumFacts,
  summariseMetric,
  trailingDays,
  type AnalyticsEventRow,
  type AnalyticsMetricSeries,
  withParentSubjectFacts,
} from '../src/index.js';

const BIZ = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

describe('the catalogue', () => {
  it('names every metric once', () => {
    const keys = ANALYTICS_METRICS.map((definition) => definition.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('gives every client event a stream metric of the same name', () => {
    for (const [type, { entityType }] of Object.entries(CLIENT_ANALYTICS_EVENTS)) {
      const definition = analyticsMetric(type);
      expect(definition?.source, type).toBe('events');
      expect(definition?.subjects, type).toContain(entityType);
    }
  });

  it('never rolls a gauge or money from the stream', () => {
    for (const definition of metricsOfSource('events')) {
      expect(definition.aggregate, definition.key).toBe('sum');
      expect(definition.unit, definition.key).toBe('count');
    }
  });

  it('reads one partition per stream metric', () => {
    expect(ANALYTICS_STREAM_EVENT_TYPES).toEqual(metricsOfSource('events').map((d) => d.key));
  });

  it('gives every source at least one metric', () => {
    for (const source of ANALYTICS_SOURCES)
      expect(metricsOfSource(source).length, source).toBeGreaterThan(0);
  });

  it('builds every dashboard from metrics its subject can answer', () => {
    for (const [name, dashboard] of Object.entries(ANALYTICS_DASHBOARDS)) {
      const listed = new Set<string>(dashboard.metrics);
      for (const key of dashboard.metrics) {
        const definition = analyticsMetric(key);
        expect(definition, `${name}: ${key}`).toBeDefined();
        expect(definition?.subjects, `${name}: ${key}`).toContain(dashboard.subjectType);
        if (name.startsWith('admin-')) {
          expect(definition?.subjects, `${name}: ${key} platform-wide`).toContain('platform');
        }
      }
      for (const ratio of dashboard.ratios) {
        const definition = ANALYTICS_RATIOS.find((entry) => entry.key === ratio);
        expect(definition, `${name}: ${ratio}`).toBeDefined();
        for (const part of [definition?.numerator ?? '', ...(definition?.denominator ?? [])]) {
          expect(listed.has(part), `${name}: ${ratio} needs ${part}`).toBe(true);
        }
      }
      for (const breakdown of dashboard.breakdowns) {
        expect(listed.has(breakdown.metric), `${name}: ${breakdown.metric}`).toBe(true);
        expect(
          analyticsMetric(breakdown.metric)?.dimensions,
          `${name}: ${breakdown.metric}`,
        ).toContain(breakdown.dimension);
      }
      for (const key of dashboard.hourOfDay) {
        expect(listed.has(key), `${name}: ${key}`).toBe(true);
        expect(analyticsMetric(key)?.source, `${name}: ${key}`).toBe('events');
      }
    }
  });

  it('gives a Pro Network its members as people, and its groups’ events and RSVPs (P100c)', () => {
    const network = ANALYTICS_DASHBOARDS.network;
    expect(network.subjectType).toBe('network');
    for (const key of network.metrics) {
      expect(analyticsMetric(key)?.subjects, key).toContain('network');
    }
    // A person in two networks is one person twice over: no platform total of network members.
    for (const key of ['network.members', 'network.members_joined', 'network.members_left']) {
      expect(analyticsMetric(key)?.subjects, key).toEqual(['network']);
    }
    expect(analyticsMetric('network.members')?.aggregate).toBe('last');
    expect(analyticsMetric('network.groups')?.aggregate).toBe('last');
    // Tickets are money, and a network has no payout account (q919).
    expect(analyticsMetric('tickets.revenue')?.subjects).not.toContain('network');
    expect(analyticsMetric('tickets.sold')?.subjects).not.toContain('network');
    // §40 reads every dashboard but the three a subject reads about itself.
    expect(ADMIN_ANALYTICS_DASHBOARDS).not.toContain('network');
  });

  it('names only metrics in ratios', () => {
    for (const ratio of ANALYTICS_RATIOS) {
      for (const part of [ratio.numerator, ...ratio.denominator]) {
        expect(analyticsMetric(part), `${ratio.key}: ${part}`).toBeDefined();
      }
    }
  });
});

describe('the ingestion SDK', () => {
  it('refuses a timestamp, a region, an account or an unknown type', () => {
    const base = { type: 'business.page_view', entityId: BIZ };
    expect(AnalyticsBatchSchema.safeParse({ events: [base] }).success).toBe(true);
    for (const extra of [{ at: '2026-01-01T00:00:00Z' }, { region: 'GB' }, { userId: OTHER }]) {
      expect(AnalyticsBatchSchema.safeParse({ events: [{ ...base, ...extra }] }).success).toBe(
        false,
      );
    }
    expect(
      AnalyticsBatchSchema.safeParse({ events: [{ ...base, type: 'ai.completion' }] }).success,
    ).toBe(false);
  });

  it('caps a batch', () => {
    const events = Array.from({ length: ANALYTICS_BATCH_MAX + 5 }, () => ({
      type: 'product.view',
      entityId: OTHER,
      source: 'feed',
    }));
    expect(AnalyticsBatchSchema.safeParse({ events }).success).toBe(false);
    expect(buildAnalyticsBatch(events)?.events).toHaveLength(ANALYTICS_BATCH_MAX);
  });

  it('drops what the server would refuse, and answers null for nothing', () => {
    expect(buildAnalyticsBatch([{ type: 'nope', entityId: BIZ }])).toBeNull();
    expect(
      buildAnalyticsBatch([{ type: 'nope' }, { type: 'business.call_click', entityId: BIZ }])
        ?.events,
    ).toEqual([{ type: 'business.call_click', entityId: BIZ }]);
  });
});

describe('rollupEventRows', () => {
  const view = (overrides: Partial<AnalyticsEventRow> = {}): AnalyticsEventRow => ({
    eventType: 'business.page_view',
    entityType: 'business',
    entityId: BIZ,
    region: 'GB',
    properties: { source: 'search' },
    ...overrides,
  });

  it('counts a row on the platform, its subject and each dimension', () => {
    const facts = rollupEventRows([
      view(),
      view({ region: null, properties: { source: 'weird' } }),
    ]);
    const value = (
      subjectId: string | null,
      dimKey: string,
      dimValue: string,
    ): number | undefined =>
      facts.find(
        (fact) =>
          fact.subjectId === subjectId && fact.dimKey === dimKey && fact.dimValue === dimValue,
      )?.value;
    expect(value(null, '', '')).toBe(2);
    expect(value(BIZ, '', '')).toBe(2);
    expect(value(BIZ, 'region', 'GB')).toBe(1);
    expect(value(BIZ, 'source', 'search')).toBe(1);
    expect(value(BIZ, 'source', 'other')).toBe(1);
  });

  it('counts an unknown type nowhere, and a funnel row on the platform only', () => {
    expect(rollupEventRows([view({ eventType: 'mystery' })])).toEqual([]);
    const facts = rollupEventRows([
      {
        eventType: 'event_funnel.sent',
        entityType: 'event',
        entityId: OTHER,
        region: null,
        properties: { eventType: 'meetup' },
      },
    ]);
    expect(facts.every((fact) => fact.subjectType === 'platform')).toBe(true);
    expect(facts.find((fact) => fact.dimKey === 'type')?.dimValue).toBe('meetup');
  });

  it('counts every row exactly once per total, whatever the mix', () => {
    const row = fc.record({
      eventType: fc.constantFrom('business.page_view', 'product.view', 'search.query', 'x.y'),
      entityType: fc.constantFrom('business', 'product', null),
      entityId: fc.constantFrom(BIZ, OTHER, null),
      region: fc.constantFrom('GB', 'US', null),
      properties: fc.constant(null),
    });
    fc.assert(
      fc.property(fc.array(row, { maxLength: 60 }), (rows) => {
        const facts = rollupEventRows(rows);
        for (const type of ['business.page_view', 'product.view', 'search.query']) {
          const expected = rows.filter((candidate) => candidate.eventType === type).length;
          const total = facts.find(
            (fact) => fact.metric === type && fact.subjectType === 'platform' && fact.dimKey === '',
          );
          expect(total?.value ?? 0).toBe(expected);
        }
        // Splitting and summing is the same as rolling up at once.
        const half = Math.floor(rows.length / 2);
        const split = sumFacts([
          ...rollupEventRows(rows.slice(0, half)),
          ...rollupEventRows(rows.slice(half)),
        ]);
        expect(new Set(split.map((f) => JSON.stringify(f)))).toEqual(
          new Set(sumFacts(facts).map((f) => JSON.stringify(f))),
        );
      }),
    );
  });
});

describe('analyticsFactsOf', () => {
  it('fans a grouped row out to the platform, each subject and each slice', () => {
    const facts = analyticsFactsOf('restaurant.reservations', [
      { subjects: { business: BIZ }, dims: { source: 'app' }, value: 3 },
      { subjects: { business: BIZ }, dims: { source: 'link' }, value: 2 },
      { subjects: { business: OTHER }, dims: { source: 'app' }, value: '4' },
      { subjects: { business: OTHER }, dims: { source: null }, value: 0 },
    ]);
    const value = (subjectId: string | null, dimValue = ''): number | undefined =>
      facts.find((fact) => fact.subjectId === subjectId && fact.dimValue === dimValue)?.value;
    expect(value(null)).toBe(9);
    expect(value(null, 'app')).toBe(7);
    expect(value(BIZ)).toBe(5);
    expect(value(BIZ, 'link')).toBe(2);
    expect(value(OTHER)).toBe(4);
  });

  it('drops money with no currency, and keeps currencies apart', () => {
    const facts = analyticsFactsOf('gifts.gmv', [
      { subjects: { business: BIZ }, currency: 'GBP', value: 500 },
      { subjects: { business: BIZ }, currency: 'EUR', value: 100 },
      { subjects: { business: BIZ }, currency: null, value: 999 },
    ]);
    expect(
      facts.filter((fact) => fact.subjectId === null).map((fact) => [fact.currency, fact.value]),
    ).toEqual([
      ['GBP', 500],
      ['EUR', 100],
    ]);
  });

  it('refuses an uncatalogued metric', () => {
    expect(() => analyticsFactsOf('made.up', [])).toThrow('not a catalogued metric');
  });

  it('keeps the platform total equal to the sum of the rows', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            subjects: fc.record({ business: fc.constantFrom(BIZ, OTHER, null) }),
            dims: fc.record({ source: fc.constantFrom('app', 'link', null) }),
            value: fc.nat(50),
          }),
          { maxLength: 30 },
        ),
        (rows) => {
          const facts = analyticsFactsOf('restaurant.reservations', rows);
          const platform = facts.find((fact) => fact.subjectId === null && fact.dimKey === '');
          expect(platform?.value ?? 0).toBe(rows.reduce((sum, row) => sum + row.value, 0));
          const bySubjects = facts
            .filter((fact) => fact.subjectId !== null && fact.dimKey === '')
            .reduce((sum, fact) => sum + fact.value, 0);
          expect(bySubjects).toBe(
            rows
              .filter((row) => row.subjects.business !== null)
              .reduce((sum, row) => sum + row.value, 0),
          );
        },
      ),
    );
  });
});

describe('summariseMetric', () => {
  const days = analyticsDaysBetween('2026-09-01', '2026-09-03');

  it('keeps unmeasured days null and measured empty days zero', () => {
    const [series] = summariseMetric({
      definition: analyticsMetric('business.page_view')!,
      days,
      measured: new Set(['2026-09-01', '2026-09-02']),
      values: [{ date: '2026-09-01', currency: '', value: 4 }],
    });
    expect(series?.series.map((point) => point.value)).toEqual([4, 0, null]);
    expect(series?.total).toBe(4);
  });

  it('answers null when nothing in the range was measured', () => {
    const [series] = summariseMetric({
      definition: analyticsMetric('business.page_view')!,
      days,
      measured: new Set(),
      values: [],
    });
    expect(series?.total).toBeNull();
  });

  it('takes the last measured day of a gauge', () => {
    const [series] = summariseMetric({
      definition: analyticsMetric('users.mau')!,
      days,
      measured: new Set(['2026-09-01', '2026-09-02']),
      values: [
        { date: '2026-09-01', currency: '', value: 10 },
        { date: '2026-09-02', currency: '', value: 12 },
      ],
    });
    expect(series?.total).toBe(12);
  });

  it('never sums two currencies', () => {
    const series = summariseMetric({
      definition: analyticsMetric('revenue.net')!,
      days,
      measured: new Set(days),
      values: [
        { date: '2026-09-01', currency: 'GBP', value: 100 },
        { date: '2026-09-02', currency: 'EUR', value: 7 },
      ],
    });
    expect(series.map((entry) => [entry.currency, entry.total])).toEqual([
      ['EUR', 7],
      ['GBP', 100],
    ]);
    expect(isMoneyUnit('minor')).toBe(true);
  });

  it('totals a flow as the sum of its measured days', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 2 }), fc.nat(1000)), { maxLength: 20 }),
        fc.array(fc.boolean(), { minLength: 3, maxLength: 3 }),
        (entries, measuredFlags) => {
          const measured = new Set(days.filter((_, index) => measuredFlags[index]));
          const values = entries.map(([index, value]) => ({
            date: days[index]!,
            currency: '',
            value,
          }));
          const [series] = summariseMetric({
            definition: analyticsMetric('search.query')!,
            days,
            measured,
            values,
          });
          const expected = values
            .filter((value) => measured.has(value.date))
            .reduce((sum, value) => sum + value.value, 0);
          expect(series?.total).toBe(measured.size === 0 ? null : expected);
        },
      ),
    );
  });
});

function totalEntry(
  metric: string,
  value: number | null,
  currency: string | null = null,
): AnalyticsMetricSeries {
  const definition = analyticsMetric(metric)!;
  return {
    metric,
    label: definition.label,
    unit: definition.unit,
    aggregate: definition.aggregate,
    currency,
    total: value,
    series: [],
  };
}

describe('computeRatios', () => {
  it('divides, and answers null for a zero or missing denominator', () => {
    expect(
      computeRatios(['ads.ctr'], [totalEntry('ads.clicks', 5), totalEntry('ads.impressions', 100)]),
    ).toEqual([{ ratio: 'ads.ctr', label: 'Click-through rate', currency: null, value: 0.05 }]);
    expect(
      computeRatios(['ads.ctr'], [totalEntry('ads.clicks', 0), totalEntry('ads.impressions', 0)])[0]
        ?.value,
    ).toBeNull();
    expect(computeRatios(['ads.ctr'], [totalEntry('ads.clicks', 3)])[0]?.value).toBeNull();
  });

  it('prices a click in each currency spent', () => {
    const ratios = computeRatios(
      ['ads.cpc'],
      [
        totalEntry('ads.spend', 300, 'GBP'),
        totalEntry('ads.spend', 50, 'EUR'),
        totalEntry('ads.clicks', 10),
      ],
    );
    expect(ratios.map((ratio) => [ratio.currency, ratio.value])).toEqual([
      ['GBP', 30],
      ['EUR', 5],
    ]);
  });

  it('divides money by money within a currency only', () => {
    const ratios = computeRatios(
      ['revenue.take_rate'],
      [
        totalEntry('revenue.net', 10, 'GBP'),
        totalEntry('revenue.gross', 100, 'GBP'),
        totalEntry('revenue.net', 1, 'EUR'),
      ],
    );
    expect(ratios).toEqual([
      expect.objectContaining({ currency: 'GBP', value: 0.1 }),
      expect.objectContaining({ currency: 'EUR', value: null }),
    ]);
  });

  it('sums a denominator of several metrics, and scales one of none', () => {
    expect(
      computeRatios(
        ['rsvp.no_show_rate'],
        [totalEntry('rsvp.no_shows', 1), totalEntry('rsvp.check_ins', 3)],
      )[0]?.value,
    ).toBe(0.25);
    expect(
      computeRatios(['subscriptions.arr'], [totalEntry('subscriptions.mrr', 100, 'GBP')])[0],
    ).toEqual(expect.objectContaining({ currency: 'GBP', value: 1200 }));
  });
});

describe('dates', () => {
  it('lists a range inclusively, and a window ending on a day', () => {
    expect(analyticsDaysBetween('2026-02-27', '2026-03-01')).toEqual([
      '2026-02-27',
      '2026-02-28',
      '2026-03-01',
    ]);
    expect(analyticsDaysBetween('2026-03-02', '2026-03-01')).toEqual([]);
    expect(trailingDays('2026-03-01', 3)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
    expect(trailingDays('2026-03-01', 30)).toHaveLength(30);
  });

  it('buckets hours by the UTC hour of the bucket', () => {
    const hours = hourOfDayHistogram([
      { bucketStart: new Date('2026-09-01T18:00:00Z'), value: 2 },
      { bucketStart: new Date('2026-09-02T18:00:00Z'), value: 3 },
      { bucketStart: new Date('2026-09-02T00:00:00Z'), value: 1 },
    ]);
    expect(hours[18]).toBe(5);
    expect(hours[0]).toBe(1);
    expect(hours.reduce((sum, value) => sum + value, 0)).toBe(6);
  });
});

/* --------------------------------------------- P101b · organization roll-ups */

describe('withParentSubjectFacts (P101b · organization roll-ups)', () => {
  const LOCATION_A = '0b0b0b0b-0000-4000-8000-00000000000a';
  const LOCATION_B = '0b0b0b0b-0000-4000-8000-00000000000b';
  const LONE = '0b0b0b0b-0000-4000-8000-00000000000c';
  const BRAND = '0f0f0f0f-0000-4000-8000-000000000001';
  const parents = new Map([
    [LOCATION_A, BRAND],
    [LOCATION_B, BRAND],
  ]);

  it('lists the organization on every business metric, and every one is a flow', () => {
    const business = ANALYTICS_METRICS.filter((metric) => metric.subjects.includes('business'));
    expect(business.length).toBeGreaterThan(20);
    for (const metric of business) {
      expect(metric.subjects, metric.key).toContain('organization');
      expect(metric.aggregate, metric.key).toBe('sum');
    }
  });

  it('sums each location’s facts into its organization, per slice; a lone listing adds nothing', () => {
    const facts = [
      ...analyticsFactsOf('services.leads', [
        { subjects: { business: LOCATION_A }, value: 2 },
        { subjects: { business: LOCATION_B }, value: 3 },
        { subjects: { business: LONE }, value: 7 },
      ]),
      ...analyticsFactsOf('ads.spend', [
        { subjects: { business: LOCATION_A }, currency: 'GBP', value: 100 },
        { subjects: { business: LOCATION_B }, currency: 'EUR', value: 50 },
      ]),
    ];
    const out = withParentSubjectFacts(facts, parents);
    const brand = out.filter((fact) => fact.subjectType === 'organization');
    expect(out.slice(0, facts.length)).toEqual(facts);
    expect(
      brand
        .filter((fact) => fact.dimKey === '')
        .map((fact) => [fact.metric, fact.currency, fact.value])
        .toSorted(),
    ).toEqual(
      [
        ['ads.spend', 'EUR', 50],
        ['ads.spend', 'GBP', 100],
        ['services.leads', '', 5],
      ].toSorted(),
    );
    expect(brand.every((fact) => fact.subjectId === BRAND)).toBe(true);
  });

  it('draws the business dashboard for an organization, never as a §40 dashboard', () => {
    expect(ANALYTICS_DASHBOARDS.organization.metrics).toEqual(
      ANALYTICS_DASHBOARDS.business.metrics,
    );
    expect(ANALYTICS_DASHBOARDS.organization.subjectType).toBe('organization');
    expect(ADMIN_ANALYTICS_DASHBOARDS).not.toContain('organization');
  });

  it('copies nothing for a metric that does not list the organization', () => {
    const facts = analyticsFactsOf('events.created', [
      { subjects: { group: LOCATION_A }, dims: { type: 'meetup' }, value: 4 },
    ]);
    expect(withParentSubjectFacts(facts, new Map([[LOCATION_A, BRAND]]))).toEqual(facts);
  });

  it('an organization’s figure is the sum of its locations’, for any facts (property)', () => {
    const location = fc.constantFrom(LOCATION_A, LOCATION_B, LONE);
    fc.assert(
      fc.property(
        fc.array(fc.record({ business: location, value: fc.integer({ min: 1, max: 1_000 }) })),
        (rows) => {
          const facts = analyticsFactsOf(
            'restaurant.reservations',
            rows.map((row) => ({ subjects: { business: row.business }, value: row.value })),
          );
          const out = withParentSubjectFacts(facts, parents);
          const brand = out
            .filter((fact) => fact.subjectType === 'organization' && fact.dimKey === '')
            .reduce((sum, fact) => sum + fact.value, 0);
          const locations = rows
            .filter((row) => row.business !== LONE)
            .reduce((sum, row) => sum + row.value, 0);
          expect(brand).toBe(locations);
        },
      ),
    );
  });
});
