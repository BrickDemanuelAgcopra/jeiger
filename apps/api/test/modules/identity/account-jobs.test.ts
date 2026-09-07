/**
 * The export job and the sweep's schedule (`AUTH-6`).
 *
 * Two background pieces whose failures are silent by nature, which is why both
 * are asserted rather than left to the integration suite:
 *
 *  - a request stuck at `pending` forever is indistinguishable from a worker
 *    that is down, so a failed build has to be **written to the row** and not
 *    only to the queue;
 *  - a schedule that fails to register produces a queue nobody fills, and a
 *    schedule registered by `api-core` would produce a queue nobody drains —
 *    so it is upserted, tolerant of a Redis blip at boot, and only in the
 *    worker.
 */

import { describe, expect, it, vi } from 'vitest';
import { UnrecoverableError } from 'bullmq';

import { ExportSubjectMissingError } from '../../../src/modules/identity/account/account-export.service.js';
import { ErasureScheduler, ERASURE_SCHEDULER_ID } from '../../../src/modules/identity/account/erasure-scheduler.js';
import { ERASURE_SWEEP_JOB } from '../../../src/modules/identity/account/erasure.jobs.js';
import { DataExportProcessor } from '../../../src/modules/identity/account/processors/data-export.processor.js';
import { FakeConfig } from './support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';
const REQUEST = '77777777-2222-4333-8444-555555555555';

const job = (data: unknown) => ({ name: 'build-export', data, attemptsMade: 0, opts: {} }) as never;

const buildProcessor = (
  options: { user?: unknown; buildFails?: Error } = {},
) => {
  const putObject = vi.fn(async (_bucket: string, _key: string) => {});
  const markStatus = vi.fn(async (_id: string, _status: string) => {});
  const markFailed = vi.fn(async (_id: string, _reason: string) => {});
  const publishExport = vi.fn(async () => ({
    token: 'tok'.repeat(15),
    expiresAt: new Date('2026-09-10T00:00:00.000Z'),
  }));
  const sendExportReady = vi.fn(async (_user: unknown, _url: string, _at: Date) => {});
  const build = vi.fn(async () => {
    if (options.buildFails !== undefined) throw options.buildFails;
    return { formatVersion: 1 };
  });

  const processor = new DataExportProcessor(
    { add: vi.fn(), deadLetter: vi.fn(async () => {}) } as never,
    { build, serialise: () => Buffer.from('{"formatVersion":1}') } as never,
    { markStatus, markFailed, publishExport } as never,
    { putObject } as never,
    {
      findById: async () =>
        'user' in options ? options.user : { id: USER, country: 'CA' },
    } as never,
    { sendExportReady } as never,
    new FakeConfig() as never,
  );

  return { processor, putObject, markStatus, markFailed, publishExport, sendExportReady, build };
};

describe('DataExportProcessor', () => {
  it('marks the request processing, writes the file, publishes and announces', async () => {
    const built = buildProcessor();
    await built.processor.process(job({ requestId: REQUEST, userId: USER }));

    // The order is the point: a "your export is ready" email that arrives before
    // the download exists is worse than one that arrives a second later.
    expect(built.markStatus).toHaveBeenCalledWith(REQUEST, 'processing');
    expect(built.putObject).toHaveBeenCalledWith(
      'private',
      `users/${USER}/exports/${REQUEST}.json`,
      expect.anything(),
      'application/json',
    );
    expect(built.publishExport).toHaveBeenCalled();
    expect(built.sendExportReady).toHaveBeenCalledOnce();
  });

  it('writes the file under the account’s own prefix, so an erasure takes it', async () => {
    const built = buildProcessor();
    await built.processor.process(job({ requestId: REQUEST, userId: USER }));
    // `ErasureService` deletes by `users/<id>/` and knows nothing about exports.
    expect(built.putObject.mock.calls[0]?.[1]).toMatch(new RegExp(`^users/${USER}/`, 'u'));
  });

  it('puts both segments of the download link in the path, never a query string', async () => {
    const built = buildProcessor();
    await built.processor.process(job({ requestId: REQUEST, userId: USER }));

    const url = built.sendExportReady.mock.calls[0]?.[1] as string;
    // A template body goes through Handlebars with escaping on, so a `?` and an
    // `&` come out encoded in the plain-text alternative.
    expect(url).toContain(`/account/exports/${REQUEST}/`);
    expect(url).not.toContain('?');
  });

  it('records a failure on the row, not only in the queue', async () => {
    const built = buildProcessor({ buildFails: new Error('opensearch is down') });

    await expect(
      built.processor.process(job({ requestId: REQUEST, userId: USER })),
    ).rejects.toThrow('opensearch is down');
    // A request stuck at `pending` forever is indistinguishable from a worker
    // that is down, and the person waiting is entitled to be told.
    expect(built.markFailed).toHaveBeenCalledWith(REQUEST, 'opensearch is down');
  });

  it('does not retry an export whose subject no longer exists', async () => {
    const gone = buildProcessor({ user: null });
    await expect(
      gone.processor.process(job({ requestId: REQUEST, userId: USER })),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(gone.markFailed).toHaveBeenCalledWith(REQUEST, 'The account no longer exists.');

    // The same when the account disappears mid-build: an account does not come
    // back, so four more attempts are four more reads of a row that is not there.
    const raced = buildProcessor({ buildFails: new ExportSubjectMissingError(USER) });
    await expect(
      raced.processor.process(job({ requestId: REQUEST, userId: USER })),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });
});

/** A scheduler over a queue whose `upsertJobScheduler` is scripted. */
const buildScheduler = (upsert = vi.fn(async (..._args: unknown[]) => ({}))) => {
  const queueFor = vi.fn(() => ({ upsertJobScheduler: upsert }));
  return {
    scheduler: new ErasureScheduler({ queueFor } as never, new FakeConfig() as never),
    upsert,
    queueFor,
  };
};

describe('ErasureScheduler', () => {
  it('upserts one schedule under a stable id, with the configured pattern', async () => {
    const { scheduler, upsert, queueFor } = buildScheduler();
    await scheduler.onApplicationBootstrap();

    expect(queueFor).toHaveBeenCalledWith('erasure');
    // Upsert under a stable id, so twenty worker pods produce one schedule
    // rather than twenty concurrent sweeps of the same table.
    expect(upsert).toHaveBeenCalledWith(
      ERASURE_SCHEDULER_ID,
      { pattern: '0 3 * * *', tz: 'UTC' },
      { name: ERASURE_SWEEP_JOB },
    );
  });

  it('carries no payload, so a config change takes effect on the next run', async () => {
    const { scheduler, upsert } = buildScheduler();
    await scheduler.onApplicationBootstrap();
    // A repeatable job's template is written once; a batch size pinned in it
    // would be the value from whenever the pod last booted.
    expect(upsert.mock.calls[0]?.[2]).not.toHaveProperty('data');
  });

  it('does not stop boot when Redis is unreachable', async () => {
    const { scheduler } = buildScheduler(vi.fn(() => Promise.reject(new Error('redis is down'))));
    // A blip at start-up must not turn one pod's restart into a pod that will
    // not start; the next restart upserts it again.
    await expect(scheduler.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});
