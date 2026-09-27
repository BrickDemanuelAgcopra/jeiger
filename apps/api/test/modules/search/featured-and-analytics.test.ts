/**
 * Editorial sponsored slots and query analytics (`SRCH-5`, feature map §5).
 *
 * The rules that are not SQL, asserted without a database:
 *
 * - **A slot's query is normalised on write**, so matching a caller's phrase at
 *   search time is an equality test rather than a comparison that has to
 *   remember to fold case — and so the database CHECK that asserts it cannot be
 *   tripped by a caller.
 * - **Every mutation audits inside its own transaction.** A pinned result is a
 *   commercial-looking decision, and "who pinned this, when, and what did it
 *   say before" has to be answerable from `admin_audit` alone.
 * - **Analytics counts a query, not a browse**, writes to both stores, and
 *   cannot fail the search that produced it.
 *
 * The SQL itself — the upsert's concurrency, the two top-N indexes, the
 * constraints — is the integration suite's.
 */

import { describe, expect, it, vi } from 'vitest';
import { normaliseSearchText } from '@jeiger/contracts';

import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { AnalyticsEventsService } from '../../../src/modules/analytics/analytics-events.service.js';
import {
  FeaturedSlotRejectedError,
  FeaturedSlotService,
  toSlot,
} from '../../../src/modules/search/featured/featured-slot.service.js';
import type { SearchFeaturedSlotRow } from '../../../src/modules/search/entities/search-featured-slot.entity.js';
import {
  SEARCH_QUERY_EVENT,
  SearchAnalyticsService,
  escapeLikePattern,
} from '../../../src/modules/search/analytics/search-analytics.service.js';
import { ACTOR, BUSINESS } from './support/fakes.js';

const SLOT = '77777777-2222-4333-8444-555555555555';

function slotRow(over: Partial<SearchFeaturedSlotRow> = {}): SearchFeaturedSlotRow {
  return {
    id: SLOT,
    entityType: 'business',
    entityId: BUSINESS,
    query: null,
    categoryId: null,
    locationId: null,
    position: 0,
    startsAt: null,
    endsAt: null,
    note: 'launch partner',
    createdAt: new Date('2026-09-01T00:00:00Z'),
    updatedAt: new Date('2026-09-01T00:00:00Z'),
    ...over,
  } as SearchFeaturedSlotRow;
}

/**
 * A `DataSource` whose transaction hands back a manager over one row.
 *
 * Narrow on purpose: the service uses four manager methods, and a fake that
 * grew a fifth would be a service that started needing one — which is a change
 * worth noticing in review.
 */
function fakeDataSource(existing?: SearchFeaturedSlotRow) {
  const saved: SearchFeaturedSlotRow[] = [];
  const deleted: string[] = [];

  const manager = {
    create: (_entity: unknown, values: Partial<SearchFeaturedSlotRow>) =>
      slotRow(values as Partial<SearchFeaturedSlotRow>),
    save: async (_entity: unknown, row: SearchFeaturedSlotRow) => {
      saved.push(row);
      return row;
    },
    findOne: async () => existing ?? null,
    delete: async (_entity: unknown, where: { id: string }) => {
      deleted.push(where.id);
      return { affected: 1 };
    },
  };

  return {
    saved,
    deleted,
    dataSource: {
      transaction: async <T>(work: (m: unknown) => Promise<T>) => work(manager),
      getRepository: () => ({ find: async () => (existing === undefined ? [] : [existing]) }),
    } as never,
  };
}

function auditSpy() {
  const records: { action: string; before: unknown; after: unknown }[] = [];
  return {
    records,
    audit: {
      record: async (entry: { action: string; before?: unknown; after?: unknown }) => {
        records.push({ action: entry.action, before: entry.before, after: entry.after });
      },
    } as unknown as AuditService,
  };
}

describe('FeaturedSlotService', () => {
  it('normalises the query on write', async () => {
    // So the query-time comparison is equality, and so the database CHECK that
    // asserts lower-case cannot be tripped by a caller.
    const { dataSource, saved } = fakeDataSource();
    const { audit } = auditSpy();
    const service = new FeaturedSlotService(dataSource, audit);

    await service.create(
      { entityType: 'business', entityId: BUSINESS, query: '  Best   COFFEE ', note: 'why' },
      ACTOR,
    );

    expect(saved[0]?.query).toBe(normaliseSearchText('Best COFFEE'));
  });

  it('audits a create with no before state', async () => {
    const { dataSource } = fakeDataSource();
    const { audit, records } = auditSpy();
    const service = new FeaturedSlotService(dataSource, audit);

    await service.create({ entityType: 'business', entityId: BUSINESS, note: 'why' }, ACTOR);

    expect(records).toHaveLength(1);
    expect(records[0]?.action).toBe('search.featured_slot.create');
    expect(records[0]?.before).toBeNull();
  });

  it('audits an update with the state it replaced', async () => {
    const existing = slotRow({ note: 'old reason', position: 3 });
    const { dataSource } = fakeDataSource(existing);
    const { audit, records } = auditSpy();
    const service = new FeaturedSlotService(dataSource, audit);

    await service.update(
      SLOT,
      { entityType: 'business', entityId: BUSINESS, note: 'new reason' },
      ACTOR,
    );

    expect(records[0]?.action).toBe('search.featured_slot.update');
    expect(records[0]?.before).toMatchObject({ note: 'old reason', position: 3 });
    expect(records[0]?.after).toMatchObject({ note: 'new reason', position: 0 });
  });

  it('audits a delete with the row it removed and no after state', async () => {
    const { dataSource, deleted } = fakeDataSource(slotRow());
    const { audit, records } = auditSpy();
    const service = new FeaturedSlotService(dataSource, audit);

    await service.remove(SLOT, ACTOR);

    expect(deleted).toEqual([SLOT]);
    expect(records[0]?.action).toBe('search.featured_slot.delete');
    expect(records[0]?.after).toBeNull();
  });

  it('refuses a slot that is not there', async () => {
    const { dataSource } = fakeDataSource();
    const { audit } = auditSpy();
    const service = new FeaturedSlotService(dataSource, audit);

    await expect(service.remove(SLOT, ACTOR)).rejects.toThrow(FeaturedSlotRejectedError);
  });

  it('presents the row as the matching rule reads it', () => {
    // `featuredSlotMatches` takes ISO instants, so the row's `Date` columns
    // have to arrive as strings rather than as objects the comparison would
    // silently coerce.
    const presented = toSlot(slotRow({ startsAt: new Date('2026-09-01T00:00:00Z') }));

    expect(presented.startsAt).toBe('2026-09-01T00:00:00.000Z');
    expect(presented.endsAt).toBeNull();
  });
});

/** A `SearchAnalyticsService` over a recording `DataSource`. */
function analyticsHarness() {
  const queries: { sql: string; params: unknown[] }[] = [];
  const events: unknown[] = [];

  const service = new SearchAnalyticsService(
    {
      query: async (sql: string, params: unknown[]) => {
        queries.push({ sql, params });
        return [];
      },
    } as never,
    {
      record: async (event: unknown) => {
        events.push(event);
      },
    } as unknown as AnalyticsEventsService,
  );

  return { service, queries, events };
}

describe('SearchAnalyticsService', () => {
  it('writes the event and the aggregate for a keyword search', async () => {
    const { service, queries, events } = analyticsHarness();

    await service.record({
      query: 'Best Coffee',
      types: ['business'],
      resultCount: 4,
      sponsoredCount: 1,
      sort: 'relevance',
      filterCount: 2,
      hasGeo: true,
      region: 'GB',
      at: new Date('2026-09-10T12:00:00Z'),
    });

    expect(events[0]).toMatchObject({ type: SEARCH_QUERY_EVENT, region: 'GB' });
    expect(queries).toHaveLength(1);
    // Normalised, so one popular search is one row.
    expect(queries[0]?.params).toEqual(['2026-09-10', 'best coffee', 'business', 0]);
  });

  it('counts a search that found nothing', async () => {
    const { service, queries } = analyticsHarness();

    await service.record({
      query: 'jetpack repair',
      types: ['business'],
      resultCount: 0,
      sponsoredCount: 0,
      sort: 'relevance',
      filterCount: 0,
      hasGeo: false,
    });

    expect(queries[0]?.params.at(-1)).toBe(1);
  });

  it('keys a global search under the "all" sentinel', async () => {
    // A primary key cannot hold NULL; the sentinel reaches the wire as `null`.
    const { service, queries } = analyticsHarness();

    await service.record({
      query: 'coffee',
      types: ['business', 'product'],
      resultCount: 1,
      sponsoredCount: 0,
      sort: 'relevance',
      filterCount: 0,
      hasGeo: false,
    });

    expect(queries[0]?.params[2]).toBe('all');
  });

  it('records the event but no aggregate row for a filter-only browse', async () => {
    // A row keyed by the empty string would be one meaningless counter with the
    // largest number on the dashboard. "How many searches carried no text" is
    // still a real question, so the event is written.
    const { service, queries, events } = analyticsHarness();

    await service.record({
      types: ['business'],
      resultCount: 3,
      sponsoredCount: 0,
      sort: 'distance',
      filterCount: 2,
      hasGeo: true,
    });

    expect(events).toHaveLength(1);
    expect(queries).toHaveLength(0);
  });

  it('carries no account id, in either store', async () => {
    // This counts what a population searched for, not what a person did.
    const { service, events } = analyticsHarness();

    await service.record({
      query: 'coffee',
      types: ['business'],
      resultCount: 1,
      sponsoredCount: 0,
      sort: 'relevance',
      filterCount: 0,
      hasGeo: false,
    });

    expect(JSON.stringify(events[0])).not.toContain('userId');
  });

  it('never throws, whatever the aggregate does', async () => {
    const failing = new SearchAnalyticsService(
      {
        query: async () => {
          throw new Error('deadlock detected');
        },
      } as never,
      { record: async () => undefined } as unknown as AnalyticsEventsService,
    );

    await expect(
      failing.record({
        query: 'coffee',
        types: ['business'],
        resultCount: 1,
        sponsoredCount: 0,
        sort: 'relevance',
        filterCount: 0,
        hasGeo: false,
      }),
    ).resolves.toBeUndefined();
  });

  it('orders the two dashboard lists by their own counters', async () => {
    const seen: string[] = [];
    const service = new SearchAnalyticsService(
      {
        query: async (sql: string) => {
          seen.push(sql);
          return [];
        },
        getRepository: () => ({
          createQueryBuilder: () => ({
            select: vi.fn().mockReturnThis(),
            addSelect: vi.fn().mockReturnThis(),
            where: vi.fn().mockReturnThis(),
            getRawOne: async () => ({ searches: '7', zero: '2' }),
          }),
        }),
      } as never,
      { record: async () => undefined } as unknown as AnalyticsEventsService,
    );

    const summary = await service.summary('2026-09-01', '2026-09-10');

    expect(summary).toMatchObject({ totalSearches: 7, totalZeroResultSearches: 2 });
    // One index cannot serve both orderings without a sort, so they are two
    // queries rather than one the console slices.
    expect(seen.some((sql) => sql.includes('ORDER BY searches DESC'))).toBe(true);
    expect(seen.some((sql) => sql.includes('ORDER BY zero_result_searches DESC'))).toBe(true);
  });
});

describe('FeaturedSlotService — reads and full writes', () => {
  it('lists every slot or one type, and the live slots for an instant', async () => {
    const finds: unknown[] = [];
    const row = slotRow({
      startsAt: new Date('2026-09-01T00:00:00Z'),
      endsAt: new Date('2026-10-01T00:00:00Z'),
    });
    const service = new FeaturedSlotService(
      {
        getRepository: () => ({
          find: async (options: unknown) => {
            finds.push(options);
            return [row];
          },
        }),
      } as never,
      auditSpy().audit,
    );
    const [listed] = await service.list();
    expect(listed).toMatchObject({
      startsAt: '2026-09-01T00:00:00.000Z',
      endsAt: '2026-10-01T00:00:00.000Z',
    });
    await service.list('product');
    expect(await service.liveSlots('business', new Date('2026-09-10T00:00:00Z'))).toHaveLength(1);
    expect(finds[0]).not.toHaveProperty('where');
    expect(finds[1]).toMatchObject({ where: { entityType: 'product' } });
    expect(finds[2]).toMatchObject({ where: { entityType: 'business' } });
  });

  it('writes every scope and a window, normalising the query, on create and update', async () => {
    const full = {
      entityType: 'product' as const,
      entityId: BUSINESS,
      query: '  Best COFFEE ',
      categoryId: 'c-1',
      locationId: 'l-1',
      position: 3,
      startsAt: '2026-09-01T00:00:00.000Z',
      endsAt: '2026-10-01T00:00:00.000Z',
      note: 'autumn',
    };
    const created = fakeDataSource();
    await new FeaturedSlotService(created.dataSource, auditSpy().audit).create(full, ACTOR);
    expect(created.saved[0]).toMatchObject({
      query: 'best coffee',
      categoryId: 'c-1',
      locationId: 'l-1',
      position: 3,
      startsAt: new Date(full.startsAt),
      endsAt: new Date(full.endsAt),
    });

    const updated = fakeDataSource(slotRow());
    const { records, audit } = auditSpy();
    const slot = await new FeaturedSlotService(updated.dataSource, audit).update(SLOT, full, null);
    expect(slot).toMatchObject({ query: 'best coffee', position: 3, locationId: 'l-1' });
    expect(records[0]?.before).toMatchObject({ query: null, position: 0 });

    const cleared = fakeDataSource(slotRow({ query: 'tea', position: 2 }));
    const back = await new FeaturedSlotService(cleared.dataSource, auditSpy().audit).update(
      SLOT,
      { entityType: 'business', entityId: BUSINESS, note: 'plain' },
      null,
    );
    expect(back).toMatchObject({ query: null, position: 0, startsAt: null, endsAt: null });
  });

  it('refuses to update or remove a slot that does not exist', async () => {
    const missing = fakeDataSource();
    const service = new FeaturedSlotService(missing.dataSource, auditSpy().audit);
    await expect(
      service.update(SLOT, { entityType: 'business', entityId: BUSINESS, note: 'x' }, null),
    ).rejects.toBeInstanceOf(FeaturedSlotRejectedError);
    await expect(service.remove(SLOT, null)).rejects.toBeInstanceOf(FeaturedSlotRejectedError);
    expect(missing.deleted).toEqual([]);
  });
});

function reading(rows: unknown[]) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const service = new SearchAnalyticsService(
    {
      query: async (sql: string, params: unknown[]) => {
        queries.push({ sql, params });
        return rows;
      },
      getRepository: () => ({
        createQueryBuilder: () => ({
          select: vi.fn().mockReturnThis(),
          addSelect: vi.fn().mockReturnThis(),
          where: vi.fn().mockReturnThis(),
          getRawOne: async () => undefined,
        }),
      }),
    } as never,
    { record: async () => undefined } as unknown as AnalyticsEventsService,
  );
  return { service, queries };
}

describe('SearchAnalyticsService — suggestions, trending and the edges', () => {
  it('completes a prefix, escaping its wildcards, and answers nothing for an empty one', async () => {
    const { service, queries } = reading([{ query: '100% coffee', searches: '12' }]);
    expect(await service.completions('   ', '2026-09-01', 5, 10)).toEqual([]);
    expect(queries).toHaveLength(0);
    expect(await service.completions('100%_x', '2026-09-01', 5, 10)).toEqual([
      { text: '100% coffee', searches: 12 },
    ]);
    expect(queries[0]?.params).toEqual(['2026-09-01', '100\\%\\_x%', 5, 10]);
  });

  it('answers the trending phrases as numbers', async () => {
    const { service, queries } = reading([{ query: 'tea', searches: '40' }]);
    expect(await service.trending('2026-09-20', 10, 5)).toEqual([{ text: 'tea', searches: 40 }]);
    expect(queries[0]?.params).toEqual(['2026-09-20', 10, 5]);
  });

  it('reads an empty total as zero, a Date day as a date, and the all-types key as null', async () => {
    const { service } = reading([
      {
        day: new Date('2026-09-02T00:00:00Z'),
        query: 'tea',
        entity_type: 'all',
        searches: '3',
        zero_result_searches: '1',
      },
    ]);
    const summary = await service.summary('2026-09-01', '2026-09-10');
    expect(summary.totalSearches).toBe(0);
    expect(summary.totalZeroResultSearches).toBe(0);
    expect(summary.topQueries[0]).toEqual({
      day: '2026-09-02',
      query: 'tea',
      entityType: null,
      searches: 3,
      zeroResultSearches: 1,
    });
  });

  it('counts a multi-type search under the all-types key, and survives a thrown non-Error', async () => {
    const queries: unknown[][] = [];
    const service = new SearchAnalyticsService(
      {
        query: async (_sql: string, params: unknown[]) => {
          queries.push(params);
          return Promise.reject('plain');
        },
      } as never,
      { record: async () => undefined } as unknown as AnalyticsEventsService,
    );
    await expect(
      service.record({
        query: 'tea',
        types: ['business', 'product'],
        resultCount: 0,
        sponsoredCount: 0,
        sort: 'relevance',
        filterCount: 0,
        hasGeo: false,
      }),
    ).resolves.toBeUndefined();
    expect(queries[0]?.[2]).toBe('all');
    expect(queries[0]?.[3]).toBe(1);
  });

  it('escapes a backslash before the wildcards', () => {
    expect(escapeLikePattern('a\\b%c_d')).toBe('a\\\\b\\%c\\_d');
  });
});
