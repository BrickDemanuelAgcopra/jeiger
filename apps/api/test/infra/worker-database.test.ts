/**
 * TASK-108z · a queue processor never reaches a repository before the
 * PostgreSQL connection is made.
 *
 * Staging, 2026-10-15T12:57Z: the repeatable `rps-outage-sweep` job failed
 * with `No metadata for "RpsGameRow" was found`. The cause is not the entity
 * list — every deployable's `DataSource` is built from the one `ENTITIES`
 * (held below) — but timing: the `DataSource` is `manualInitialization`, TypeORM
 * builds metadata in `initialize()`, and a processor never asked for it. Now
 * `JeigerWorkerHost.process()` calls `DatabaseService.ensureInitialized()`
 * first (prod operator, 2026-10-17: prove the worker's metadata, and fix a real
 * gap if there is one).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { Inject, Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Job } from 'bullmq';
import { DataSource, getMetadataArgsStorage } from 'typeorm';
import { describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { DatabaseService } from '../../src/infra/database/database.service.js';
import { ENTITIES } from '../../src/infra/database/entity-registry.js';
import { JeigerWorkerHost } from '../../src/infra/queue/base.processor.js';
import { QueueService } from '../../src/infra/queue/queue.service.js';
import { RpsCycleRow, RpsGameRow } from '../../src/modules/game/entities/rps-game.entity.js';

const job = {
  id: 'job-1',
  name: 'rps-outage-sweep',
  attemptsMade: 0,
  opts: { attempts: 3 },
  data: {},
} as unknown as Job;

const CALLS = Symbol('calls');

/** Shaped like a real processor: the queue service plus its own dependency. */
@Injectable()
class SweepProcessor extends JeigerWorkerHost<object, string> {
  protected readonly queue = 'game-forfeit' as const;
  constructor(
    queues: QueueService,
    @Inject(CALLS) private readonly calls: string[],
  ) {
    super(queues);
  }
  protected handle(): Promise<string> {
    this.calls.push('handle');
    return Promise.resolve('swept');
  }
}

async function boot(ensureInitialized: () => Promise<unknown>) {
  const calls: string[] = [];
  const database = {
    ensureInitialized: vi.fn(async () => {
      calls.push('ensureInitialized');
      return ensureInitialized();
    }),
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      SweepProcessor,
      { provide: CALLS, useValue: calls },
      { provide: QueueService, useValue: { deadLetter: vi.fn() } },
      { provide: DatabaseService, useValue: database },
    ],
  }).compile();
  return { processor: moduleRef.get(SweepProcessor), calls, database };
}

describe('JeigerWorkerHost: the database is connected before any job is handled', () => {
  it('Nest injects DatabaseService into a subclass, and process() connects before handle()', async () => {
    const { processor, calls, database } = await boot(() => Promise.resolve(undefined));
    await expect(processor.process(job)).resolves.toBe('swept');
    expect(database.ensureInitialized).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['ensureInitialized', 'handle']);
  });

  it('a database that cannot be reached fails the job with that error, and handle() never runs', async () => {
    const { processor, calls } = await boot(() =>
      Promise.reject(new Error('connect ECONNREFUSED')),
    );
    await expect(processor.process(job)).rejects.toThrow('connect ECONNREFUSED');
    expect(calls).toEqual(['ensureInitialized']);
  });
});

/** Every file under src/ that declares a TypeORM entity. */
function entityFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return entityFiles(path);
    return path.endsWith('.ts') && readFileSync(path, 'utf8').includes('@Entity(') ? [path] : [];
  });
}

describe('the entity list every deployable builds its DataSource from', () => {
  it('names every @Entity class under src/', async () => {
    const src = resolve(import.meta.dirname, '../../src');
    await Promise.all(entityFiles(src).map((file) => import(pathToFileURL(file).href)));
    const registered = new Set<unknown>(ENTITIES);
    const missing = getMetadataArgsStorage()
      .tables.filter((table) => table.type === 'regular' || table.type === 'entity-child')
      .map((table) => table.target)
      .filter((target) => typeof target === 'function' && !registered.has(target))
      .map((target) => (target as { name: string }).name);
    expect(missing).toEqual([]);
  }, 60_000);

  it('builds metadata for RpsGameRow exactly as api-worker builds its DataSource', async () => {
    // DatabaseModule's options, without a connection: buildMetadatas() is what
    // initialize() runs after connecting, and it needs no database.
    const dataSource = new DataSource(
      dataSourceOptionsFrom({
        DATABASE_URL: 'postgres://nobody:nothing@127.0.0.1:1/none',
        DATABASE_POOL_MAX: 1,
        OTEL_SERVICE_NAME: 'jeiger-api-worker',
      }),
    );
    await (dataSource as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
    expect(dataSource.hasMetadata(RpsGameRow)).toBe(true);
    expect(dataSource.hasMetadata(RpsCycleRow)).toBe(true);
    expect(dataSource.isInitialized).toBe(false);
  });
});
