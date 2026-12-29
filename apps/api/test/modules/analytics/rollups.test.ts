/**
 * The rollups (P89 · `ANA-1`), against an in-memory fact store with the real
 * one's replace-per-source-and-bucket semantics.
 *
 * - the stream: every page of every stream partition of an hour is read, the
 *   hour's facts replace the last ones, and a day is its hours re-read and
 *   summed — written only when all twenty-four were;
 * - the nightly pass: each source's day is replaced, a throwing source leaves
 *   its previous figures and last success in place and says why, a catalogued
 *   source nobody registered is a failure rather than a zero, and a source
 *   cannot write a metric that is not its own;
 * - the queue: the hourly job rolls the previous UTC hour, an unknown job fails.
 */

import { UnrecoverableError, type Job } from 'bullmq';
import {
  ANALYTICS_STREAM_EVENT_TYPES,
  analyticsFactsOf,
  type AnalyticsFactDraft,
} from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { CassandraService } from '../../../src/infra/cassandra/cassandra.service.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import {
  AnalyticsProcessor,
  previousHourStart,
} from '../../../src/modules/analytics/analytics-jobs.module.js';
import type { ActiveUsersService } from '../../../src/modules/analytics/active-users.service.js';
import {
  CONTRIBUTOR_SOURCES,
  NightlyRollupService,
} from '../../../src/modules/analytics/rollup/nightly-rollup.service.js';
import {
  StreamRollupError,
  StreamRollupService,
} from '../../../src/modules/analytics/rollup/stream-rollup.service.js';
import {
  AnalyticsSourceRegistry,
  validateSourceFacts,
} from '../../../src/modules/analytics/sources/analytics-source.registry.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { FakeConfigStore } from '../entitlement/support/fakes.js';
import { FakeFactStore } from './support/fake-fact-store.js';
import { AnalyticsParentSubjects } from '../../../src/modules/analytics/sources/parent-subjects.service.js';

/** P101b: which organization each listing was a location of — none unless a test says so. */
const parentsOf = (map: Record<string, string> = {}) =>
  new AnalyticsParentSubjects({
    organizationOf: async () => null,
    activeOrganizationOf: async () => null,
    activeLocationsOf: async () => [],
    organizationsOfBusinessesDuring: async () => new Map(Object.entries(map)),
    locationDaysOf: async () => [],
    locationGroupsOf: async () => [],
  });

const BIZ = '00000000-0000-4000-8000-0000000000b1';
const DAY = new Date('2026-09-20T00:00:00.000Z');
const NOW = new Date('2026-09-23T02:30:00.000Z');

interface StoredEvent {
  day: string;
  hour: number;
  type: string;
  row: Record<string, unknown>;
}

/** A Cassandra that pages every partition two rows at a time. */
function fakeCassandra(events: StoredEvent[], failing = false) {
  const reads: { params: unknown[]; pageState: unknown }[] = [];
  const cassandra = {
    for: () => ({
      execute: async (_cql: string, params: unknown[], options: { pageState?: string }) => {
        if (failing) throw new Error('no replicas available');
        reads.push({ params, pageState: options.pageState });
        const [day, hour, type] = params as [string, number, string];
        const rows = events
          .filter((event) => event.day === day && event.hour === hour && event.type === type)
          .map((event) => event.row);
        const offset = options.pageState === undefined ? 0 : Number(options.pageState);
        const page = rows.slice(offset, offset + 2);
        return {
          rows: page,
          pageState: offset + 2 < rows.length ? String(offset + 2) : undefined,
        };
      },
    }),
  } as unknown as CassandraService;
  return { cassandra, reads };
}

const view = (hour: number, source = 'search'): StoredEvent => ({
  day: '2026-09-20',
  hour,
  type: 'business.page_view',
  row: { entity_type: 'business', entity_id: BIZ, region: 'GB', properties: { source } },
});

describe('StreamRollupService', () => {
  it('reads every page of every stream partition of the hour', async () => {
    const events = [view(9), view(9), view(9), view(9, 'feed'), view(9, 'ad')];
    const { cassandra, reads } = fakeCassandra(events);
    const store = new FakeFactStore();
    const service = new StreamRollupService(cassandra, store.asStore(), parentsOf());

    await service.rollHour(new Date('2026-09-20T09:00:00.000Z'), NOW);

    const types = new Set(reads.map((read) => read.params[2]));
    expect(types).toEqual(new Set(ANALYTICS_STREAM_EVENT_TYPES));
    const pageViewReads = reads.filter((read) => read.params[2] === 'business.page_view');
    expect(pageViewReads.map((read) => read.pageState)).toEqual([undefined, '2', '4']);

    const total = store.rows.find(
      (row) => row.metric === 'business.page_view' && row.subjectId === BIZ && row.dimKey === '',
    );
    expect(total?.value).toBe(5);
    expect(total?.grain).toBe('hour');
  });

  it('replaces an hour rather than adding to it', async () => {
    const { cassandra } = fakeCassandra([view(9), view(9)]);
    const store = new FakeFactStore();
    const service = new StreamRollupService(cassandra, store.asStore(), parentsOf());
    const hour = new Date('2026-09-20T09:00:00.000Z');
    await service.rollHour(hour, NOW);
    await service.rollHour(hour, NOW);
    const totals = store.rows.filter(
      (row) =>
        row.metric === 'business.page_view' && row.subjectType === 'platform' && row.dimKey === '',
    );
    expect(totals.map((row) => row.value)).toEqual([2]);
  });

  it('writes a day as the sum of its twenty-four hours', async () => {
    const { cassandra } = fakeCassandra([view(0), view(9), view(9), view(23, 'feed')]);
    const store = new FakeFactStore();
    await new StreamRollupService(cassandra, store.asStore(), parentsOf()).rollDay(DAY, NOW);

    const day = (subjectId: string | null, dimValue = '') =>
      store.rows.find(
        (row) =>
          row.grain === 'day' &&
          row.metric === 'business.page_view' &&
          row.subjectId === subjectId &&
          row.dimValue === dimValue,
      )?.value;
    expect(day(BIZ)).toBe(4);
    expect(day(null)).toBe(4);
    expect(day(BIZ, 'search')).toBe(3);
    expect(day(BIZ, 'GB')).toBe(4);
    expect(store.run({ grain: 'day', bucketStart: DAY, source: 'events' })?.succeededAt).toEqual(
      NOW,
    );
  });

  it('records a failed hour and a failed day, and writes no day from missing hours', async () => {
    const { cassandra } = fakeCassandra([], true);
    const store = new FakeFactStore();
    const service = new StreamRollupService(cassandra, store.asStore(), parentsOf());

    await expect(service.rollDay(DAY, NOW)).rejects.toBeInstanceOf(StreamRollupError);
    expect(store.run({ grain: 'hour', bucketStart: DAY, source: 'events' })?.error).toContain(
      'no replicas',
    );
    const dayRun = store.run({ grain: 'day', bucketStart: DAY, source: 'events' });
    expect(dayRun?.succeededAt).toBeNull();
    expect(dayRun?.failedAt).toEqual(NOW);
    expect(store.rows.filter((row) => row.grain === 'day')).toEqual([]);
  });
});

describe('validateSourceFacts', () => {
  const fact = (overrides: Partial<AnalyticsFactDraft>): AnalyticsFactDraft => ({
    metric: 'restaurant.reservations',
    subjectType: 'business',
    subjectId: BIZ,
    dimKey: '',
    dimValue: '',
    currency: '',
    value: 1,
    ...overrides,
  });

  it('keeps a source to its own metrics, subjects, dimensions and units', () => {
    const { valid, rejected } = validateSourceFacts('restaurant', [
      fact({}),
      fact({ metric: 'ads.clicks' }),
      fact({ metric: 'made.up' }),
      fact({ subjectType: 'group' }),
      fact({ subjectType: 'platform' }),
      fact({ dimKey: 'region', dimValue: 'GB' }),
      fact({ dimKey: 'source', dimValue: '' }),
      fact({ currency: 'GBP' }),
      fact({ value: -1 }),
      fact({ value: Number.NaN }),
      fact({ dimKey: 'source', dimValue: 'app', value: 2.6 }),
    ]);
    expect(valid).toEqual([fact({}), fact({ dimKey: 'source', dimValue: 'app', value: 3 })]);
    expect(rejected).toEqual([
      'ads.clicks: belongs to ads',
      'made.up: not a catalogued metric',
      'restaurant.reservations: has no group subject',
      'restaurant.reservations: subject id does not match subject type',
      'restaurant.reservations: has no region dimension',
      'restaurant.reservations: dimension key and value disagree',
      'restaurant.reservations: currency does not match the unit',
      'restaurant.reservations: value is not a non-negative number',
      'restaurant.reservations: value is not a non-negative number',
    ]);
  });

  it('requires a currency on money', () => {
    const money = fact({ metric: 'gifts.gmv', currency: '' });
    expect(validateSourceFacts('commerce', [money]).rejected).toEqual([
      'gifts.gmv: currency does not match the unit',
    ]);
    expect(validateSourceFacts('commerce', [{ ...money, currency: 'GBP' }]).valid).toHaveLength(1);
  });
});

describe('AnalyticsSourceRegistry', () => {
  it('lets a second instance of a module replace its source rather than failing boot', async () => {
    // `api-worker` instantiates `GameModule` twice (PRD §12 q717); a throw here
    // took the worker down at boot in P89's live walk.
    const registry = new AnalyticsSourceRegistry();
    registry.register({ name: 'trust', factsFor: async () => [] });
    const second = analyticsFactsOf('trust.cases_resolved', [{ value: 1 }]);
    expect(() => registry.register({ name: 'trust', factsFor: async () => second })).not.toThrow();
    expect(registry.names()).toEqual(['trust']);
    await expect(registry.get('trust')!.factsFor(DAY, DAY)).resolves.toEqual(second);
  });
});

function nightly(
  options: {
    store?: FakeFactStore;
    registry?: AnalyticsSourceRegistry;
    organizations?: Record<string, string>;
  } = {},
) {
  const store = options.store ?? new FakeFactStore();
  const registry = options.registry ?? new AnalyticsSourceRegistry();
  const stream = { rollDay: vi.fn(async () => 0) };
  const activeUsers = { countsFor: vi.fn(async () => ({ dau: 3, wau: 5, mau: 8 })) };
  const config = new FakeConfigStore();
  const service = new NightlyRollupService(
    store.asStore(),
    stream as unknown as StreamRollupService,
    activeUsers as unknown as ActiveUsersService,
    registry,
    config as unknown as ConfigStore,
    parentsOf(options.organizations),
  );
  return { service, store, registry, stream, activeUsers, config };
}

describe('NightlyRollupService', () => {
  it('writes every registered source and fails every unregistered one', async () => {
    const { service, store, registry } = nightly();
    registry.register({
      name: 'restaurant',
      factsFor: async () =>
        analyticsFactsOf('restaurant.reservations', [{ subjects: { business: BIZ }, value: 4 }]),
    });

    const outcome = await service.runDay(DAY, NOW);

    expect(outcome.ok).toEqual(['events', 'active_users', 'restaurant']);
    expect(outcome.failed).toEqual(CONTRIBUTOR_SOURCES.filter((name) => name !== 'restaurant'));
    expect(store.run({ grain: 'day', bucketStart: DAY, source: 'identity' })?.error).toBe(
      'no "identity" analytics source is registered in this process',
    );
    expect(
      store.rows
        .filter((row) => row.source === 'active_users')
        .map((row) => [row.metric, row.value]),
    ).toEqual([
      ['users.dau', 3],
      ['users.wau', 5],
      ['users.mau', 8],
    ]);
    expect(
      store.rows.find((row) => row.metric === 'restaurant.reservations' && row.subjectId === BIZ)
        ?.value,
    ).toBe(4);
  });

  it('keeps yesterday’s figures and last success when a source fails today', async () => {
    const store = new FakeFactStore();
    const registry = new AnalyticsSourceRegistry();
    let broken = false;
    registry.register({
      name: 'trust',
      factsFor: async () => {
        if (broken) throw new Error('database unreachable');
        return analyticsFactsOf('trust.cases_resolved', [{ value: 2 }]);
      },
    });
    const { service } = nightly({ store, registry });

    await service.runDay(DAY, new Date('2026-09-21T02:30:00.000Z'));
    broken = true;
    const outcome = await service.runDay(DAY, NOW);

    expect(outcome.failed).toContain('trust');
    const run = store.run({ grain: 'day', bucketStart: DAY, source: 'trust' });
    expect(run?.succeededAt).toEqual(new Date('2026-09-21T02:30:00.000Z'));
    expect(run?.error).toBe('database unreachable');
    expect(store.rows.find((row) => row.metric === 'trust.cases_resolved')?.value).toBe(2);
  });

  it('drops what a source may not write and keeps the rest', async () => {
    const { service, store, registry } = nightly();
    registry.register({
      name: 'game',
      factsFor: async () => [
        ...analyticsFactsOf('rps.forfeits', [{ value: 1 }]),
        ...analyticsFactsOf('ads.clicks', [{ value: 99 }]),
      ],
    });
    await service.runDay(DAY, NOW);
    expect(store.rows.filter((row) => row.source === 'game').map((row) => row.metric)).toEqual([
      'rps.forfeits',
    ]);
  });

  it('carries on past a failed stream day', async () => {
    const { service, stream } = nightly();
    stream.rollDay.mockRejectedValueOnce(new Error('cluster down'));
    const outcome = await service.runDay(DAY, NOW);
    expect(outcome.failed[0]).toBe('events');
    expect(outcome.ok).toContain('active_users');
  });

  it('recomputes the last analytics.recompute_days days, oldest first, ending yesterday', async () => {
    const { service, config } = nightly();
    config.overrides.set('analytics.recompute_days', 3);
    const days = await service.runRecent(NOW);
    expect(days.map((day) => day.day)).toEqual(['2026-09-20', '2026-09-21', '2026-09-22']);
  });
});

function processor() {
  const stream = { rollHour: vi.fn(async () => 7) };
  const nightlyRollup = { runRecent: vi.fn(async () => []) };
  return {
    stream,
    nightlyRollup,
    processor: new AnalyticsProcessor(
      {} as QueueService,
      stream as unknown as StreamRollupService,
      nightlyRollup as unknown as NightlyRollupService,
    ),
  };
}

const handle = (target: AnalyticsProcessor, name: string) =>
  (target as unknown as { handle(job: Job): Promise<unknown> }).handle({ name } as Job);

describe('AnalyticsProcessor', () => {
  it('rolls the previous UTC hour', async () => {
    expect(previousHourStart(new Date('2026-09-20T10:05:00.000Z'))).toEqual(
      new Date('2026-09-20T09:00:00.000Z'),
    );
    const { processor: target, stream } = processor();
    await handle(target, 'hourly');
    expect(stream.rollHour).toHaveBeenCalledOnce();
  });

  it('runs the nightly pass', async () => {
    const { processor: target, nightlyRollup } = processor();
    await handle(target, 'nightly');
    expect(nightlyRollup.runRecent).toHaveBeenCalledOnce();
  });

  it('fails a job name it does not know', async () => {
    const { processor: target } = processor();
    await expect(handle(target, 'weekly')).rejects.toBeInstanceOf(UnrecoverableError);
  });
});
