/**
 * `MediaStore` — the statements it builds and the order it builds them in.
 *
 * The SQL runs against a real PostgreSQL in `media.integration.test.ts`; this
 * file asserts the half a database cannot show, and three of those are the
 * reason it exists:
 *
 * 1. **The reorder writes negatives first.** `(owner_type, owner_id, position)`
 *    is unique, so writing the new indices directly collides the moment two
 *    items swap. The two-pass write is what avoids that without deferring the
 *    constraint — and a refactor that "simplified" it away would pass every
 *    integration test that never swaps two items.
 * 2. **The insert takes a write lock while it reads `MAX(position)`.** Without
 *    it two concurrent uploads to one gallery read the same maximum and the
 *    second insert violates the unique index.
 * 3. **A rejected item does not count against the per-entity limit**, so a run
 *    of bad uploads cannot permanently consume somebody's gallery.
 */

import { describe, expect, it } from 'vitest';
import { FindOperator, type DataSource, type EntityManager, type Repository } from 'typeorm';

import type { MediaReportRow } from '../../../src/modules/content/media/entities/media-report.entity.js';
import type { MediaRow } from '../../../src/modules/content/media/entities/media.entity.js';
import { MediaNotFoundError, MediaStore } from '../../../src/modules/content/media/media.store.js';

const OWNER = '11111111-2222-4333-8444-555555555555';
const MEDIA = '22222222-2222-4333-8444-555555555555';

interface Call {
  readonly method: string;
  readonly argument: unknown;
}

interface Harness {
  readonly store: MediaStore;
  readonly calls: Call[];
  /** Every query-builder step, in order — `update`, `set`, `where`, `execute`… */
  readonly builder: { step: string; argument: unknown }[];
}

/** The `where` clause of a recorded repository call, or a clear failure. */
function whereOf(call: Call | undefined): Record<string, unknown> {
  const argument = call?.argument as { where?: Record<string, unknown> } | undefined;
  if (argument?.where === undefined) throw new Error('the call recorded no where clause');
  return argument.where;
}

/**
 * A repository that records what it was asked to do.
 *
 * The query-builder fake returns itself from every step and records the call,
 * which is what lets the assertions below read like the statement.
 */
function harness(rows: unknown[] = [], raw: unknown = { position: '3' }): Harness {
  const calls: Call[] = [];
  const builder: Harness['builder'] = [];

  const queryBuilder = new Proxy(
    {},
    {
      get: (_target, property: string) => {
        if (property === 'getRawOne') return async () => raw;
        if (property === 'getMany') return async () => rows;
        if (property === 'execute') {
          return async () => {
            builder.push({ step: 'execute', argument: undefined });
            // Also on the shared call log, so the *order* of the reorder's two
            // passes is assertable — two separate arrays have no common index.
            calls.push({ method: 'execute', argument: undefined });
            return { affected: rows.length };
          };
        }
        return (...args: unknown[]) => {
          builder.push({ step: property, argument: args.length === 1 ? args[0] : args });
          return queryBuilder;
        };
      },
    },
  ) as never;

  const repository = {
    findOne: async (options: unknown) => {
      calls.push({ method: 'findOne', argument: options });
      return rows.at(0) ?? null;
    },
    find: async (options: unknown) => {
      calls.push({ method: 'find', argument: options });
      return rows;
    },
    findAndCount: async (options: unknown) => {
      calls.push({ method: 'findAndCount', argument: options });
      return [rows, rows.length];
    },
    count: async (options: unknown) => {
      calls.push({ method: 'count', argument: options });
      return rows.length;
    },
    countBy: async (where: unknown) => {
      calls.push({ method: 'countBy', argument: where });
      return rows.length;
    },
    create: (row: unknown) => row,
    save: async (row: unknown) => {
      calls.push({ method: 'save', argument: row });
      return row;
    },
    update: async (where: unknown, changes: unknown) => {
      calls.push({ method: 'update', argument: { where, changes } });
      return { affected: 1 };
    },
    increment: async (where: unknown, column: unknown, by: unknown) => {
      calls.push({ method: 'increment', argument: { where, column, by } });
      return { affected: 1 };
    },
    delete: async (where: unknown) => {
      calls.push({ method: 'delete', argument: where });
      return { affected: rows.length };
    },
    createQueryBuilder: () => queryBuilder,
  };

  const manager = {
    getRepository: () => repository,
    query: async (sql: string, values: unknown[]) => {
      calls.push({ method: 'query', argument: { sql, values } });
      return [];
    },
  } as unknown as EntityManager;
  const dataSource = {
    transaction: async (run: (m: EntityManager) => Promise<unknown>) => run(manager),
  } as unknown as DataSource;

  return {
    store: new MediaStore(
      repository as unknown as Repository<MediaRow>,
      repository as unknown as Repository<MediaReportRow>,
      dataSource,
    ),
    calls,
    builder,
  };
}

describe('reading one item', () => {
  it('answers null for an id that is not there', async () => {
    expect(await harness([]).store.byId(MEDIA)).toBeNull();
  });

  it('throws a named error when a caller requires one', async () => {
    await expect(harness([]).store.require(MEDIA)).rejects.toThrow(MediaNotFoundError);
  });
});

describe('inserting', () => {
  it('locks the gallery while it computes the next position', async () => {
    const h = harness();

    await h.store.insertAtEnd({
      id: MEDIA,
      ownerType: 'profile',
      ownerId: OWNER,
      kind: 'image',
      status: 'approved',
      sensitive: false,
      perceptualHash: null,
      variants: {},
      caption: null,
      label: null,
      beforeAfter: null,
      moderation: null,
      originalKey: 'k',
      originalMime: 'image/png',
      contentHash: 'h',
      byteSize: 1,
      width: 1,
      height: 1,
      durationSeconds: null,
      published: false,
      uploadedBy: OWNER,
    });

    // Without the lock, two concurrent uploads read the same MAX(position) and
    // the second insert violates the unique index. It is an *advisory* lock
    // rather than `FOR UPDATE`: PostgreSQL rejects that alongside an aggregate,
    // and a row lock would not exist at all for the first upload to an empty
    // gallery — which is precisely the race.
    const lock = h.calls.find((call) => call.method === 'query');
    expect(lock?.argument).toEqual({
      sql: 'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
      values: ['profile', OWNER],
    });
    expect(h.builder.find((step) => step.step === 'select')?.argument).toEqual([
      'COALESCE(MAX(media.position), -1) + 1',
      'position',
    ]);
    // …and it is taken before the maximum is read, or it serialises nothing.
    expect(h.calls.indexOf(lock!)).toBeLessThan(
      h.calls.findIndex((call) => call.method === 'save'),
    );
  });

  it('places the row at the position the lock computed, and keeps the caller’s id', async () => {
    const h = harness([], { position: '7' });

    const row = await h.store.insertAtEnd({
      id: MEDIA,
      ownerType: 'profile',
      ownerId: OWNER,
      kind: 'image',
      status: 'approved',
      sensitive: false,
      perceptualHash: null,
      variants: {},
      caption: null,
      label: null,
      beforeAfter: null,
      moderation: null,
      originalKey: 'k',
      originalMime: 'image/png',
      contentHash: 'h',
      byteSize: 1,
      width: 1,
      height: 1,
      durationSeconds: null,
      published: false,
      uploadedBy: OWNER,
    });

    // The object keys were built from this id before the row existed.
    expect(row.id).toBe(MEDIA);
    // `pg` hands a bigint-shaped aggregate back as a string.
    expect(row.position).toBe(7);
  });
});

describe('the per-entity count', () => {
  it('counts pending and approved items, and not rejected ones', async () => {
    const h = harness([{}, {}]);

    await h.store.countFor('business', OWNER, 'image');

    const where = whereOf(h.calls.at(0));
    expect(where['status']).toBeInstanceOf(FindOperator);
    expect((where['status'] as FindOperator<string>).value).toEqual(['pending', 'approved']);
  });
});

describe('the gallery read', () => {
  it('orders by position, then by creation, so ties are stable', async () => {
    const h = harness();

    await h.store.gallery({ ownerType: 'business', ownerId: OWNER, limit: 10 });

    expect(h.calls.at(0)?.argument).toMatchObject({
      order: { position: 'ASC', createdAt: 'ASC' },
      take: 10,
    });
  });

  it('omits the status filter when the caller wants every state', async () => {
    const h = harness();

    await h.store.gallery({ ownerType: 'business', ownerId: OWNER, limit: 5 });

    const where = whereOf(h.calls.at(0));
    expect(where).not.toHaveProperty('status');
  });

  it('applies a kind filter when one is given', async () => {
    const h = harness();

    await h.store.gallery({ ownerType: 'business', ownerId: OWNER, kind: 'video', limit: 5 });

    const where = whereOf(h.calls.at(0));
    expect(where['kind']).toBe('video');
  });
});

describe('the popular ranking', () => {
  it('is approved-only, windowed, and ordered by views then recency', async () => {
    const h = harness();
    const since = new Date('2026-08-01T00:00:00.000Z');

    await h.store.popular('business', OWNER, since, 12);

    const steps = h.builder.map((step) => step.step);
    expect(steps).toContain('orderBy');
    expect(h.builder.find((step) => step.step === 'orderBy')?.argument).toEqual([
      'media.view_count',
      'DESC',
    ]);
    expect(h.builder.find((step) => step.step === 'addOrderBy')?.argument).toEqual([
      'media.created_at',
      'DESC',
    ]);
    // Every value is bound, never interpolated (CLAUDE.md: parameterized only).
    const bound = h.builder.filter((step) => step.step === 'andWhere').map((step) => step.argument);
    expect(bound).toContainEqual(['media.status = :status', { status: 'approved' }]);
    expect(bound).toContainEqual(['media.created_at >= :since', { since }]);
  });
});

describe('the moderation queue', () => {
  it('reads oldest first, so nothing starves', async () => {
    const h = harness([{}]);

    await h.store.queue('pending', 20, 40);

    expect(h.calls.at(0)?.argument).toMatchObject({
      where: { status: 'pending' },
      order: { createdAt: 'ASC' },
      take: 20,
      skip: 40,
    });
  });
});

describe('the reorder', () => {
  it('moves every row to a negative range before writing the new indices', async () => {
    const h = harness();

    await h.store.reorder('business', OWNER, [MEDIA, OWNER]);

    // The unique index means a direct write collides the moment two items swap.
    const set = h.builder.find((step) => step.step === 'set')?.argument as {
      position: () => string;
    };
    expect(set.position()).toBe('-1 - position');
    expect(h.calls.findIndex((call) => call.method === 'execute')).toBeLessThan(
      h.calls.findIndex((call) => call.method === 'update'),
    );
  });

  it('writes each id at its index, scoped to the owner', async () => {
    const h = harness();

    await h.store.reorder('business', OWNER, [MEDIA, OWNER]);

    const updates = h.calls.filter((call) => call.method === 'update').map((call) => call.argument);
    expect(updates).toEqual([
      { where: { id: MEDIA, ownerType: 'business', ownerId: OWNER }, changes: { position: 0 } },
      { where: { id: OWNER, ownerType: 'business', ownerId: OWNER }, changes: { position: 1 } },
    ]);
  });

  it('is a no-op for an empty list rather than clearing the gallery', async () => {
    const h = harness();

    await h.store.reorder('business', OWNER, []);

    expect(h.calls.filter((call) => call.method === 'update')).toHaveLength(0);
  });
});

describe('the small writes', () => {
  it('increments a view atomically rather than reading and writing back', async () => {
    const h = harness();

    await h.store.recordView(MEDIA);

    // Concurrent viewers must not overwrite each other's count.
    expect(h.calls.at(0)).toEqual({
      method: 'increment',
      argument: { where: { id: MEDIA }, column: 'viewCount', by: 1 },
    });
  });

  it('applies a decision with its verdict in the same update', async () => {
    const h = harness();

    await h.store.applyDecision(MEDIA, 'approved', {
      status: 'approved',
      pipeline: 'console',
      decidedAt: '2026-09-08T10:00:00.000Z',
      signals: [],
    });

    expect(h.calls.at(0)?.argument).toMatchObject({
      where: { id: MEDIA },
      changes: { status: 'approved' },
    });
  });

  it('marks publication as its own fact, not a derivation', async () => {
    const h = harness();

    await h.store.markPublished(MEDIA, true);

    expect(h.calls.at(0)?.argument).toEqual({
      where: { id: MEDIA },
      changes: { published: true },
    });
  });

  it('looks a rejected hash up by hash and status together', async () => {
    const h = harness([{}]);

    expect(await h.store.hasRejected('abc')).toBe(true);
    expect(h.calls.at(0)).toEqual({
      method: 'countBy',
      argument: { contentHash: 'abc', status: 'rejected' },
    });
  });

  it('answers false when no row matches', async () => {
    expect(await harness([]).store.hasRejected('abc')).toBe(false);
  });
});

describe('reports', () => {
  it('upserts on (media_id, reporter_id) rather than racing the unique index', async () => {
    const h = harness([{ mediaId: MEDIA, reporterId: OWNER }]);

    await h.store.recordReport({ mediaId: MEDIA, reporterId: OWNER, reason: 'spam', detail: null });

    // Two taps on a Report button would otherwise turn the second into a 500.
    expect(h.builder.find((step) => step.step === 'orUpdate')?.argument).toEqual([
      ['reason', 'detail', 'updated_at'],
      ['media_id', 'reporter_id'],
    ]);
  });

  it('fails loudly if the row it just wrote cannot be read back', async () => {
    const h = harness([]);

    await expect(
      h.store.recordReport({ mediaId: MEDIA, reporterId: OWNER, reason: 'spam', detail: null }),
    ).rejects.toThrow(/could not be read back/u);
  });

  it('counts a media item’s reports', async () => {
    const h = harness([{}, {}]);
    expect(await h.store.countReports(MEDIA)).toBe(2);
  });

  it('reports how many of a person’s own reports it removed', async () => {
    const h = harness([{}, {}, {}]);
    expect(await h.store.deleteReportsBy(OWNER)).toBe(3);
  });
});

describe('the data-rights reads', () => {
  it('finds everything a person uploaded, oldest first', async () => {
    const h = harness([{}]);

    await h.store.byUploader(OWNER);

    expect(h.calls.at(0)?.argument).toEqual({
      where: { uploadedBy: OWNER },
      order: { createdAt: 'ASC' },
    });
  });

  it('finds a person’s own profile album by owner, not by uploader', async () => {
    const h = harness([{}]);

    await h.store.ownedByUser(OWNER);

    expect(h.calls.at(0)?.argument).toEqual({
      where: { ownerType: 'profile', ownerId: OWNER },
    });
  });

  it('short-circuits a lookup of no ids rather than issuing IN ()', async () => {
    const h = harness([{}]);

    expect(await h.store.byIds([])).toEqual([]);
    expect(h.calls).toHaveLength(0);
  });
});
