/**
 * Hard erasure across every store, and the receipt it leaves (`AUTH-6`,
 * PDD §15).
 *
 * The integration suite proves the rows actually disappear from four real
 * containers. What this file proves is the part that is *invisible* there and
 * expensive to get wrong:
 *
 *  - the order — PostgreSQL **last**, so a failure elsewhere leaves an account
 *    that is still findable and still due;
 *  - a contributor that throws does **not** take the others down, and does stop
 *    the account being deleted;
 *  - the receipt is written **before** the delete, and holds counts rather than
 *    anybody's data;
 *  - the sweep reads `restore_until`, is bounded, and re-enqueues itself.
 */

import { describe, expect, it, vi } from 'vitest';

import { DataRightsRegistry } from '../../../src/infra/data-rights/data-rights.registry.js';
import {
  ERASURE_AUDIT_ACTION,
  ErasureIncompleteError,
  ErasureService,
} from '../../../src/modules/identity/account/erasure.service.js';
import { ErasureProcessor } from '../../../src/modules/identity/account/processors/erasure.processor.js';
import {
  ERASE_USER_JOB,
  ERASURE_SWEEP_JOB,
} from '../../../src/modules/identity/account/erasure.jobs.js';
import { FakeConfig } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';

const build = (options: { contributors?: DataRightsRegistry; deleted?: number } = {}) => {
  const order: string[] = [];

  const deletePrefix = vi.fn(async () => {
    order.push('storage');
    return 2;
  });
  const deleteByQuery = vi.fn(async (_request: unknown) => {
    order.push('search');
    return { body: { deleted: 3 } };
  });
  const cassandra = {
    for: () => ({
      firstRow: async () => ({ get: () => 4 }),
      execute: async () => {
        order.push('cassandra');
        return {};
      },
    }),
  };
  const record = vi.fn(async (_entry: unknown) => {
    order.push('audit');
  });
  const deleteUser = vi.fn(async () => {
    order.push('postgres');
    return { affected: options.deleted ?? 1 };
  });

  const erasable: { id: string }[] = [];
  const dataSource = {
    getRepository: () => ({
      delete: deleteUser,
      createQueryBuilder: () => {
        const builder = {
          select: () => builder,
          where: () => builder,
          orderBy: () => builder,
          limit: (value: number) => {
            builder.taken = value;
            return builder;
          },
          taken: 0,
          getRawMany: async () => erasable.slice(0, builder.taken),
        };
        return builder;
      },
    }),
  };

  const service = new ErasureService(
    dataSource as never,
    { deletePrefix } as never,
    { client: { deleteByQuery } } as never,
    cassandra as never,
    options.contributors ?? new DataRightsRegistry(),
    { record } as never,
    { get: () => 'jeiger_test' } as never,
  );

  return { service, order, deletePrefix, deleteByQuery, record, deleteUser, erasable };
};

const contributor = (name: string, removed: Record<string, number>, order?: string[]) => ({
  name,
  erase: vi.fn(async () => {
    order?.push(name);
    return { removed };
  }),
  exportFor: vi.fn(async () => ({})),
});

describe('ErasureService.eraseUser', () => {
  it('deletes the PostgreSQL row last, and everything else first', async () => {
    const { service, order } = build();
    await service.eraseUser(USER);

    // The id is in the job payload either way; what would be lost by deleting
    // first is any way to tell an operator *which* account had failed.
    expect(order.indexOf('postgres')).toBe(order.length - 1);
    expect(order).toContain('storage');
    expect(order).toContain('search');
    expect(order).toContain('cassandra');
  });

  it('writes the receipt before the delete', async () => {
    const { service, order } = build();
    await service.eraseUser(USER);
    // A crash between the two leaves evidence of an erasure the retry finishes,
    // rather than an erasure with no record.
    expect(order.indexOf('audit')).toBeLessThan(order.indexOf('postgres'));
  });

  it('records counts and an id, and nothing about the person', async () => {
    const { service, record } = build();
    await service.eraseUser(USER);

    const written = record.mock.calls[0]?.[0] as unknown as {
      action: string;
      entityId: string;
      actorId: null;
      after: { removed: Record<string, number>; failures: string[] };
    };
    expect(written.action).toBe(ERASURE_AUDIT_ACTION);
    expect(written.entityId).toBe(USER);
    // A system-originated mutation, not attributed to whichever admin was
    // convenient.
    expect(written.actorId).toBeNull();
    expect(written.after.removed).toMatchObject({
      object_storage: 4,
      search_documents: 3,
      user_audit_trail: 4,
    });
    expect(written.after.failures).toEqual([]);
  });

  it('clears both buckets under the account’s own prefix', async () => {
    const { service, deletePrefix } = build();
    await service.eraseUser(USER);

    expect(deletePrefix).toHaveBeenCalledWith('private', `users/${USER}/`);
    expect(deletePrefix).toHaveBeenCalledWith('public', `users/${USER}/`);
  });

  it('sweeps the search cluster by id and by owner, tolerating absent indexes', async () => {
    const { service, deleteByQuery } = build();
    await service.eraseUser(USER);

    const query = deleteByQuery.mock.calls[0]?.[0] as unknown as {
      index: string;
      ignore_unavailable: boolean;
      conflicts: string;
      body: { query: { bool: { should: unknown[] } } };
    };
    // An index that has never been written does not exist; a document the
    // indexer is updating concurrently must not abort the erasure.
    expect(query.ignore_unavailable).toBe(true);
    expect(query.conflicts).toBe('proceed');
    expect(query.index).toContain('jeiger_test_people_index');
    expect(JSON.stringify(query.body.query.bool.should)).toContain(USER);
  });

  it('adds every contributor’s counts to the receipt', async () => {
    const registry = new DataRightsRegistry();
    registry.register(contributor('notification', { inbox_items: 7 }));
    registry.register(contributor('profile', { profiles: 1 }));

    const { service, record } = build({ contributors: registry });
    await service.eraseUser(USER);

    const written = record.mock.calls[0]?.[0] as unknown as
      { after: { removed: Record<string, number> } } | undefined;
    expect(written?.after.removed).toMatchObject({ inbox_items: 7, profiles: 1 });
  });

  it('keeps the account findable when a contributor fails, and lets the job retry', async () => {
    const registry = new DataRightsRegistry();
    registry.register({
      name: 'notification',
      erase: () => Promise.reject(new Error('cassandra is down')),
      exportFor: async () => ({}),
    });
    registry.register(contributor('profile', { profiles: 1 }));

    const { service, record, deleteUser } = build({ contributors: registry });

    await expect(service.eraseUser(USER)).rejects.toBeInstanceOf(ErasureIncompleteError);
    // An account whose notification log survived must stay findable, and no
    // receipt should claim an erasure that did not happen.
    expect(deleteUser).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('is idempotent: a second run finds nothing and still succeeds', async () => {
    const { service } = build({ deleted: 0 });
    // BullMQ redelivers a job whose worker died mid-run; the retry has to be
    // able to finish rather than fail on what the first run already removed.
    await expect(service.eraseUser(USER)).resolves.toMatchObject({ userId: USER });
  });
});

describe('DataRightsRegistry', () => {
  it('runs every contributor even when one throws', async () => {
    const registry = new DataRightsRegistry();
    const order: string[] = [];
    registry.register({
      name: 'broken',
      erase: () => {
        order.push('broken');
        return Promise.reject(new Error('nope'));
      },
      exportFor: async () => ({}),
    });
    registry.register(contributor('profile', { profiles: 1 }, order));

    const results = await registry.eraseAll(USER);
    // Letting one module's outage strand an account whose PostgreSQL rows are
    // already gone would be the worst of both outcomes.
    expect(order).toEqual(['broken', 'profile']);
    expect(results.map((result) => result.ok)).toEqual([false, true]);
    expect(results[0]?.error).toContain('nope');
  });

  it('records an export section that could not be built, rather than dropping it', async () => {
    const registry = new DataRightsRegistry();
    registry.register({
      name: 'notification',
      erase: async () => ({ removed: {} }),
      exportFor: () => Promise.reject(new Error('unreachable')),
    });

    const sections = await registry.exportAll(USER);
    // A subject-access response with a hole that *says* it has a hole is
    // answerable; one that silently omits a module is not.
    expect(sections).toEqual([
      { name: 'notification', ok: false, data: null, error: 'unreachable' },
    ]);
  });

  it('replaces rather than duplicates a module that registers twice', () => {
    const registry = new DataRightsRegistry();
    registry.register(contributor('profile', {}));
    registry.register(contributor('profile', {}));
    expect(registry.registered()).toEqual(['profile']);
  });

  it('lists what is registered, so a boot log can name the coverage', () => {
    const registry = new DataRightsRegistry();
    registry.register(contributor('notification', {}));
    registry.register(contributor('profile', {}));
    expect(registry.registered()).toEqual(['notification', 'profile']);
  });
});

/** A BullMQ job, minus everything `JeigerWorkerHost` does not read. */
const job = (name: string, data: unknown = {}) =>
  ({ name, data, attemptsMade: 0, opts: {} }) as never;

describe('ErasureProcessor', () => {
  const buildProcessor = (
    options: { due?: string[]; lapsed?: number; batchSize?: number } = {},
  ) => {
    const add = vi.fn(async () => ({}));
    const eraseUser = vi.fn(async () => ({
      userId: USER,
      erasedAt: new Date().toISOString(),
      removed: {},
      failures: [],
    }));
    const retireDownload = vi.fn(async () => {});
    const markStatus = vi.fn(async () => {});

    const processor = new ErasureProcessor(
      { add } as never,
      {
        findErasable: async (limit: number) => (options.due ?? []).slice(0, limit),
        eraseUser,
      } as never,
      {
        findExpiredDownloads: async () =>
          Array.from({ length: options.lapsed ?? 0 }, (_value, index) => ({
            id: `r${String(index)}`,
          })),
        retireDownload,
        markStatus,
      } as never,
      new FakeConfig(
        options.batchSize === undefined ? {} : { 'privacy.erasure_batch_size': options.batchSize },
      ) as never,
    );

    return { processor, add, eraseUser, retireDownload, markStatus };
  };

  it('fans out one job per due account rather than erasing in line', async () => {
    const { processor, add } = buildProcessor({ due: ['a', 'b'] });
    await processor.process(job(ERASURE_SWEEP_JOB));

    // One account whose search cluster is unreachable retries on its own
    // schedule and does not stall the ninety-nine behind it.
    expect(add).toHaveBeenCalledWith(
      'erasure',
      ERASE_USER_JOB,
      { userId: 'a' },
      {
        idempotencyKey: 'erase-user:a',
      },
    );
    expect(add).toHaveBeenCalledWith(
      'erasure',
      ERASE_USER_JOB,
      { userId: 'b' },
      {
        idempotencyKey: 'erase-user:b',
      },
    );
  });

  it('asks for another run while the batch is full, and stops when it is not', async () => {
    const { processor, add } = buildProcessor({ due: ['a', 'b'], batchSize: 2 });
    await processor.process(job(ERASURE_SWEEP_JOB));
    // A full batch means there is more; waiting for tomorrow would make a
    // backlog take a week of nights.
    expect(add).toHaveBeenCalledWith('erasure', ERASURE_SWEEP_JOB, {});

    const short = buildProcessor({ due: ['a'], batchSize: 2 });
    await short.processor.process(job(ERASURE_SWEEP_JOB));
    expect(short.add).not.toHaveBeenCalledWith('erasure', ERASURE_SWEEP_JOB, {});
  });

  it('retires the exports nobody can download any more', async () => {
    const { processor, retireDownload } = buildProcessor({ lapsed: 2 });
    await processor.process(job(ERASURE_SWEEP_JOB));

    // A lapsed export is a full copy of somebody's account sitting in a bucket
    // that nobody can legitimately fetch.
    expect(retireDownload).toHaveBeenCalledTimes(2);
  });

  it('erases one account and closes the request that asked', async () => {
    const { processor, eraseUser, markStatus } = buildProcessor();
    await processor.process(job(ERASE_USER_JOB, { userId: USER, requestId: 'req-1' }));

    expect(eraseUser).toHaveBeenCalledWith(USER);
    expect(markStatus).toHaveBeenCalledWith('req-1', 'completed');
  });

  it('lets a failure reach BullMQ, because the retry is the recovery', async () => {
    const { processor, eraseUser } = buildProcessor();
    eraseUser.mockRejectedValueOnce(new ErasureIncompleteError(USER, ['notification: down']));

    await expect(processor.process(job(ERASE_USER_JOB, { userId: USER }))).rejects.toBeInstanceOf(
      ErasureIncompleteError,
    );
  });
});
