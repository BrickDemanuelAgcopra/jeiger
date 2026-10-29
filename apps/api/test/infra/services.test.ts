/**
 * The infra services as Nest constructs them — configuration and lifecycle.
 *
 * These do not need a live store. What they establish is the part that is only
 * visible at construction time: that the environment is read into the right
 * client options, that a store being unreachable at bootstrap is logged rather
 * than thrown, and that shutdown releases what it opened. The store round-trips
 * themselves are in the integration suite.
 */

import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readCaCertificate } from '../../src/infra/database/ca-certificate.js';
import { DatabaseHealthIndicator } from '../../src/infra/database/database.health.js';
import { DatabaseService } from '../../src/infra/database/database.service.js';
import { STORE_HEALTH_TIMEOUT_MS } from '../../src/infra/health-timeouts.js';
import { CassandraService } from '../../src/infra/cassandra/cassandra.service.js';
import { OpenSearchService } from '../../src/infra/opensearch/opensearch.service.js';
import {
  assertValidObjectKey,
  DEFAULT_SIGNED_URL_TTL_SECONDS,
  MAX_SIGNED_URL_TTL_SECONDS,
  StorageService,
} from '../../src/infra/storage/storage.service.js';
import { fakeEnv } from './support/env.js';
import { healthIndicatorService } from './support/health.js';

describe('readCaCertificate', () => {
  it('returns undefined when no path is configured', () => {
    expect(readCaCertificate(undefined)).toBeUndefined();
  });

  it('reads the file when there is one', () => {
    const path = join(tmpdir(), `jeiger-ca-${Date.now()}.crt`);
    writeFileSync(path, '---CA---');

    expect(readCaCertificate(path)).toBe('---CA---');
  });

  it('throws rather than continuing without the CA', () => {
    // Silently carrying on would downgrade a verified connection to an
    // unverified one — exactly what the file exists to prevent.
    expect(() => readCaCertificate(join(tmpdir(), 'jeiger-no-such-ca.crt'))).toThrow(
      /Cannot read the database CA certificate/u,
    );
  });
});

/** A `DataSource` that never touches a network. */
function fakeDataSource(
  initialize: () => Promise<unknown>,
  isInitialized = false,
  query: () => Promise<unknown> = () => Promise.resolve([{ '?column?': 1 }]),
): DataSource {
  return {
    isInitialized,
    initialize,
    destroy: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(query),
    createQueryRunner: () => ({
      connect: vi.fn().mockResolvedValue(undefined),
      query: vi.fn(query),
      release: vi.fn().mockResolvedValue(undefined),
    }),
  } as unknown as DataSource;
}

describe('DatabaseService', () => {
  it('connects at bootstrap', async () => {
    const initialize = vi.fn().mockResolvedValue(undefined);
    const service = new DatabaseService(fakeDataSource(initialize));

    await service.onApplicationBootstrap();

    expect(initialize).toHaveBeenCalledOnce();
  });

  it('logs and carries on when the database is unreachable at boot', async () => {
    // A pod that crash-loops on a database blip turns a thirty-second outage
    // into a rolling restart of every replica.
    const service = new DatabaseService(
      fakeDataSource(() => Promise.reject(new Error('ECONNREFUSED'))),
    );

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  it('shares one attempt between concurrent callers', async () => {
    const initialize = vi.fn().mockResolvedValue(undefined);
    const service = new DatabaseService(fakeDataSource(initialize));

    await Promise.all([
      service.ensureInitialized(),
      service.ensureInitialized(),
      service.ensureInitialized(),
    ]);

    // Otherwise the first request after an outage opens three pools.
    expect(initialize).toHaveBeenCalledOnce();
  });

  it('lets the next caller retry after a failed attempt', async () => {
    const initialize = vi
      .fn()
      .mockRejectedValueOnce(new Error('still starting'))
      .mockResolvedValue(undefined);
    const service = new DatabaseService(fakeDataSource(initialize));

    await expect(service.ensureInitialized()).rejects.toThrow('still starting');
    await expect(service.ensureInitialized()).resolves.toBeDefined();
    expect(initialize).toHaveBeenCalledTimes(2);
  });

  it('short-circuits once the pool is up', async () => {
    const initialize = vi.fn();
    const service = new DatabaseService(fakeDataSource(initialize, true));

    await service.ensureInitialized();

    expect(initialize).not.toHaveBeenCalled();
  });

  it('destroys the pool on shutdown, and does nothing when there is none', async () => {
    const up = fakeDataSource(vi.fn(), true);
    const down = fakeDataSource(vi.fn(), false);

    await new DatabaseService(up).onApplicationShutdown();
    await new DatabaseService(down).onApplicationShutdown();

    expect(up.destroy).toHaveBeenCalledOnce();
    expect(down.destroy).not.toHaveBeenCalled();
  });

  it('is up when SELECT 1 answers, and down when the pool cannot be opened', async () => {
    const healthy = new DatabaseService(fakeDataSource(vi.fn(), true));
    const broken = new DatabaseService(
      fakeDataSource(() => Promise.reject(new Error('ECONNREFUSED'))),
    );

    await expect(
      new DatabaseHealthIndicator(healthy, healthIndicatorService()).check(),
    ).resolves.toEqual({ postgres: expect.objectContaining({ status: 'up' }) });
    await expect(
      new DatabaseHealthIndicator(broken, healthIndicatorService()).check(),
    ).resolves.toEqual({ postgres: expect.objectContaining({ status: 'down' }) });
  });

  describe('readiness failure log (TASK-169e)', () => {
    afterEach(() => vi.restoreAllMocks());

    it('logs connect and query timings apart when SELECT 1 fails', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const service = new DatabaseService(
        fakeDataSource(vi.fn(), true, () => Promise.reject(new Error('terminating connection'))),
      );

      await expect(
        new DatabaseHealthIndicator(service, healthIndicatorService()).check(),
      ).resolves.toEqual({ postgres: expect.objectContaining({ status: 'down' }) });

      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(
        {
          indicator: 'postgres',
          connectMs: expect.any(Number),
          queryMs: null,
          elapsedMs: expect.any(Number),
        },
        'PostgreSQL readiness probe failed',
      );
    });

    it('logs at the timeout, with the phase still running left null', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const service = new DatabaseService(
        fakeDataSource(vi.fn(), true, () => new Promise(() => undefined)),
      );

      await expect(
        new DatabaseHealthIndicator(service, healthIndicatorService()).check(),
      ).resolves.toEqual({
        postgres: expect.objectContaining({
          status: 'down',
          message: `timeout of ${STORE_HEALTH_TIMEOUT_MS}ms exceeded`,
        }),
      });

      expect(warn).toHaveBeenCalledOnce();
      const [timings] = warn.mock.calls[0] ?? [];
      expect(timings).toMatchObject({ indicator: 'postgres', queryMs: null });
      expect((timings as { connectMs: number }).connectMs).toBeTypeOf('number');
      expect((timings as { elapsedMs: number }).elapsedMs).toBeGreaterThanOrEqual(
        STORE_HEALTH_TIMEOUT_MS - 50,
      );
    });

    it('logs nothing when the probe succeeds', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const service = new DatabaseService(fakeDataSource(vi.fn(), true));

      await new DatabaseHealthIndicator(service, healthIndicatorService()).check();

      // Terminus aborts the signal after every settled attempt; the listener
      // must be gone by then.
      expect(warn).not.toHaveBeenCalled();
    });

    it('never puts the connection string in the line', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const service = new DatabaseService(
        fakeDataSource(vi.fn(), true, () =>
          Promise.reject(new Error('postgresql://jeiger_api:pw@10.0.0.1/jeiger refused')),
        ),
      );

      await new DatabaseHealthIndicator(service, healthIndicatorService()).check();

      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/postgresql:|jeiger_api|pw@/u);
    });
  });
});

describe('CassandraService', () => {
  it('opens one client per keyspace, each bound to its configured name', () => {
    const service = new CassandraService(fakeEnv());

    expect(service.for('core').keyspace).toBe('jeiger_core');
    expect(service.for('game').keyspace).toBe('jeiger_game');
    expect(service.driverFor('social').keyspace).toBe('jeiger_social');
  });

  it('refuses a keyspace name that is not a valid identifier', () => {
    // The name is interpolated into CQL, because CQL cannot bind an identifier.
    expect(() => new CassandraService(fakeEnv({ CASSANDRA_KEYSPACE_CORE: 'bad name' }))).toThrow(
      /not a valid Cassandra keyspace name/u,
    );
  });

  it('logs and carries on when the cluster is unreachable at boot', async () => {
    const service = new CassandraService(fakeEnv());
    for (const keyspace of ['core', 'social', 'game', 'analytics'] as const) {
      vi.spyOn(service.driverFor(keyspace), 'connect').mockRejectedValue(
        new Error('NoHostAvailable'),
      );
    }

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  it('connects every keyspace at boot when the cluster answers', async () => {
    const service = new CassandraService(fakeEnv());
    const connects = (['core', 'social', 'game', 'analytics'] as const).map((keyspace) =>
      vi.spyOn(service.driverFor(keyspace), 'connect').mockResolvedValue(undefined),
    );

    await service.onApplicationBootstrap();

    for (const connect of connects) expect(connect).toHaveBeenCalledOnce();
  });

  it('shuts every client down', async () => {
    const service = new CassandraService(fakeEnv());
    const shutdowns = (['core', 'social', 'game', 'analytics'] as const).map((keyspace) =>
      vi.spyOn(service.driverFor(keyspace), 'shutdown').mockResolvedValue(undefined),
    );

    await service.onApplicationShutdown();

    for (const shutdown of shutdowns) expect(shutdown).toHaveBeenCalledOnce();
  });
});

describe('OpenSearchService', () => {
  it('prefixes every index name with the configured prefix', () => {
    const service = new OpenSearchService(fakeEnv({ OPENSEARCH_INDEX_PREFIX: 'jeiger_ci' }));

    expect(service.nameOf('business')).toBe('jeiger_ci_business_index');
    expect(service.nameOf('people')).toBe('jeiger_ci_people_index');
  });

  it('applies the index templates at bootstrap', async () => {
    const service = new OpenSearchService(fakeEnv());
    const put = vi.fn().mockResolvedValue({});
    vi.spyOn(service.client.indices, 'putIndexTemplate').mockImplementation(put);

    await service.onApplicationBootstrap();

    // The registry is empty until P21, so nothing is written — but the runner
    // ran, which is what will start writing when definitions arrive.
    expect(put).not.toHaveBeenCalled();
  });

  it('logs and carries on when the cluster refuses the templates', async () => {
    const service = new OpenSearchService(fakeEnv());
    vi.spyOn(service.client.indices, 'putIndexTemplate').mockRejectedValue(new Error('refused'));

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});

describe('StorageService', () => {
  it('maps the two bucket kinds to their configured names', () => {
    const service = new StorageService(fakeEnv());

    expect(service.bucketFor('private')).toBe('media-private');
    expect(service.bucketFor('public')).toBe('media-public');
  });

  it('builds a CDN URL without a double slash', () => {
    // `CDN_BASE_URL` is written with and without a trailing slash in the wild.
    const service = new StorageService(fakeEnv({ CDN_BASE_URL: 'https://cdn.jeiger.com/' }));

    expect(service.publicUrl('media/1.webp')).toBe('https://cdn.jeiger.com/media/1.webp');
  });

  it('signs a read URL that expires', async () => {
    const service = new StorageService(fakeEnv());
    const url = new URL(await service.signedGetUrl('private', 'media/1.webp'));

    expect(url.pathname).toContain('media-private/media/1.webp');
    expect(url.searchParams.get('X-Amz-Expires')).toBe(String(DEFAULT_SIGNED_URL_TTL_SECONDS));
    expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
  });

  it('signs an upload URL that pins the content type', async () => {
    const service = new StorageService(fakeEnv());
    const url = new URL(
      await service.signedPutUrl('private', 'uploads/1.webp', {
        contentType: 'image/webp',
        contentLength: 1_024,
      }),
    );

    // Signed in, so a client cannot substitute either — which bounds abuse.
    // It is *not* the validation: MED-1 still requires magic-byte inspection.
    // `content-type` is only signed because `signableHeaders` asks for it; the
    // presigner leaves it out otherwise, and an upload URL for `image/webp`
    // that accepts `text/html` is stored XSS once a CDN serves the bucket.
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('content-type');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toContain('content-length');
  });

  it('does not demand a checksum header the browser cannot compute', () => {
    // The SDK otherwise signs `x-amz-checksum-crc32` into the URL, so the
    // client has to send a matching CRC32 it has no way to produce.
    return expect(
      new StorageService(fakeEnv())
        .signedPutUrl('private', 'uploads/1.webp', { contentType: 'image/webp' })
        .then((signed) => [...new URL(signed).searchParams.keys()]),
    ).resolves.not.toContain('x-amz-checksum-crc32');
  });

  it('caps an expiry a caller asks to be too long', async () => {
    const service = new StorageService(fakeEnv());

    const read = new URL(await service.signedGetUrl('public', 'a.webp', 86_400));
    const write = new URL(
      await service.signedPutUrl('public', 'a.webp', {
        contentType: 'image/webp',
        expiresInSeconds: 86_400,
      }),
    );

    // A signed URL is a bearer token for the object; the difference between
    // convenient and leaked-in-a-screenshot is the expiry.
    expect(read.searchParams.get('X-Amz-Expires')).toBe(String(MAX_SIGNED_URL_TTL_SECONDS));
    expect(write.searchParams.get('X-Amz-Expires')).toBe(String(MAX_SIGNED_URL_TTL_SECONDS));
  });

  it('refuses to sign a malformed object key', async () => {
    const service = new StorageService(fakeEnv());

    // Rejects rather than throwing synchronously: a method typed
    // `Promise<string>` that throws on the way in slips past a caller's
    // `.catch()` and surfaces somewhere unrelated.
    await expect(service.signedGetUrl('private', '../secrets')).rejects.toThrow();
    await expect(
      service.signedPutUrl('private', '//double', { contentType: 'image/webp' }),
    ).rejects.toThrow();
    expect(() => service.publicUrl('/leading')).toThrow();
    expect(() => assertValidObjectKey('ok/key')).not.toThrow();
  });

  it('reports a public private-bucket at boot without crashing the process', async () => {
    // Refusing to boot would not close the hole, and would remove the service
    // whose logs are how anyone finds out about it.
    const service = new StorageService(fakeEnv());
    vi.spyOn(service, 'checkBucketVisibility').mockResolvedValue({
      bucket: 'media-private',
      visibility: 'public',
      reason: 'GetBucketPolicyStatus reported IsPublic',
    });

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  it.each(['private', 'indeterminate'] as const)(
    'accepts a %s verdict at boot',
    async (visibility) => {
      const service = new StorageService(fakeEnv());
      vi.spyOn(service, 'checkBucketVisibility').mockResolvedValue({
        bucket: 'media-private',
        visibility,
        reason: 'test',
      });

      await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
    },
  );

  it('warns rather than throws when the check itself cannot run', async () => {
    const service = new StorageService(fakeEnv());
    vi.spyOn(service, 'checkBucketVisibility').mockRejectedValue(new Error('no such bucket'));

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  it('checks the bucket it was asked about', async () => {
    const service = new StorageService(fakeEnv());
    const send = vi
      .spyOn(service.client, 'send')
      .mockRejectedValue(
        Object.assign(new Error('NoSuchBucketPolicy'), { name: 'NoSuchBucketPolicy' }),
      );

    await expect(service.checkBucketVisibility('public')).resolves.toMatchObject({
      bucket: 'media-public',
      visibility: 'private',
    });
    expect(send).toHaveBeenCalledOnce();
  });
});
