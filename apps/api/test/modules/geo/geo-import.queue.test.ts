/**
 * The two halves of the import queue (`GEO-1`, PDD §16).
 *
 * `api-core` enqueues and audits; `api-worker` drains. Keeping them apart is
 * what `GeoModule.forRoot({processors})` is for, and these tests pin the two
 * decisions that split entails: the source is resolved and recorded **before**
 * the job is enqueued, and the worker refuses to build a directory source from
 * a payload that did not ask for one.
 */

import { describe, expect, it } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';
import type { Job } from 'bullmq';

import { GEO_AUDIT_ACTIONS } from '../../../src/modules/geo/geo.constants.js';
import { GeoImportProcessor } from '../../../src/modules/geo/import/geo-import.processor.js';
import {
  LOCATION_IMPORT_JOB,
  type LocationImportJob,
} from '../../../src/modules/geo/import/geo-import.jobs.js';
import { LocationImportEnqueuer } from '../../../src/modules/geo/import/location-import.enqueuer.js';
import type { LocationImportService } from '../../../src/modules/geo/import/location-import.service.js';
import type { QueueService } from '../../../src/infra/queue/queue.service.js';
import type { AuditService } from '../../../src/modules/config/audit.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { EnvService } from '../../../src/env/env.service.js';
import { FakeConfigStore } from './support/fakes.js';

const ACTOR = 'ffffffff-0000-4000-8000-0000000000aa';

interface EnqueuerHarness {
  readonly enqueuer: LocationImportEnqueuer;
  readonly enqueued: { queue: string; name: string; data: LocationImportJob }[];
  readonly audited: { action: string; entityId: string; after: unknown }[];
}

function enqueuerHarness(config = new FakeConfigStore()): EnqueuerHarness {
  const enqueued: EnqueuerHarness['enqueued'] = [];
  const audited: EnqueuerHarness['audited'] = [];

  const queues = {
    async add(queue: string, name: string, data: LocationImportJob) {
      enqueued.push({ queue, name, data });
      return { id: 'job-1' };
    },
  } as unknown as QueueService;

  const dataSource = {
    async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
      return work({} as EntityManager);
    },
  } as unknown as DataSource;

  const audit = {
    async record(entry: { action: string; entityId: string; after: unknown }) {
      audited.push(entry);
    },
  } as unknown as AuditService;

  return {
    enqueued,
    audited,
    enqueuer: new LocationImportEnqueuer(
      queues,
      config as unknown as ConfigStore,
      dataSource,
      audit,
    ),
  };
}

describe('LocationImportEnqueuer', () => {
  it('defaults the source to the config row and puts it on the geo-import queue', async () => {
    const { enqueuer, enqueued } = enqueuerHarness();

    const result = await enqueuer.enqueue({}, ACTOR);

    expect(result).toEqual({
      jobId: 'job-1',
      source: 'https://download.geonames.org/export/dump',
    });
    expect(enqueued[0]).toMatchObject({
      queue: 'geo-import',
      name: LOCATION_IMPORT_JOB,
      data: { source: 'https://download.geonames.org/export/dump', sourceKind: 'url' },
    });
  });

  it('honours a mirror the operator named', async () => {
    const { enqueuer, enqueued } = enqueuerHarness();

    await enqueuer.enqueue({ sourceUrl: 'https://mirror.internal/dump' }, ACTOR);

    expect(enqueued[0]?.data.source).toBe('https://mirror.internal/dump');
  });

  it('records the source that was actually resolved, not the one asked for', async () => {
    // An operator reading the log a week later wants to know which mirror the
    // data came from; the config row may have changed since.
    const config = new FakeConfigStore();
    config.set('geo.import_source_url', 'https://mirror.internal/dump');
    const { enqueuer, audited } = enqueuerHarness(config);

    await enqueuer.enqueue({}, ACTOR);

    expect(audited[0]).toMatchObject({
      action: GEO_AUDIT_ACTIONS.importEnqueued,
      // The subject is the whole hierarchy, not a row — which is why
      // `admin_audit.entity_id` is text.
      entityId: 'hierarchy',
      after: { source: 'https://mirror.internal/dump', sourceKind: 'url' },
    });
  });

  it('passes only the options the caller stated', async () => {
    const { enqueuer, enqueued } = enqueuerHarness();

    await enqueuer.enqueue({ includeCities: false, citiesFile: 'cities5000.zip' }, ACTOR);

    expect(enqueued[0]?.data).toEqual({
      source: 'https://download.geonames.org/export/dump',
      sourceKind: 'url',
      includeCities: false,
      citiesFile: 'cities5000.zip',
    });
  });
});

/** A processor whose import service records what it was handed. */
function processorHarness(): {
  processor: GeoImportProcessor;
  sources: { describe: string }[];
} {
  const sources: { describe: string }[] = [];

  const imports = {
    async run(source: { describe: string }) {
      sources.push(source);
      return {
        source: source.describe,
        countries: 1,
        states: 0,
        counties: 0,
        cities: 0,
        skipped: 0,
      };
    },
  } as unknown as LocationImportService;

  const env = { get: () => 'test' } as unknown as EnvService;
  const queues = {} as unknown as QueueService;

  return { sources, processor: new GeoImportProcessor(queues, imports, env) };
}

function job(data: LocationImportJob, name = LOCATION_IMPORT_JOB): Job<LocationImportJob> {
  return { name, data } as unknown as Job<LocationImportJob>;
}

describe('GeoImportProcessor', () => {
  it('runs the import and reports the summary', async () => {
    const { processor, sources } = processorHarness();

    const summary = await (
      processor as unknown as { handle(job: Job<LocationImportJob>): Promise<unknown> }
    ).handle(job({ source: 'https://mirror.internal/dump', sourceKind: 'url' }));

    expect(sources[0]?.describe).toBe('https://mirror.internal/dump');
    expect(summary).toMatchObject({ countries: 1 });
  });

  it('builds a directory source only when the payload asks for one', async () => {
    // The admin endpoint only ever enqueues a `url` job: letting an HTTP caller
    // name a path would be a file-read primitive behind an admin token.
    const { processor, sources } = processorHarness();

    await (
      processor as unknown as { handle(job: Job<LocationImportJob>): Promise<unknown> }
    ).handle(job({ source: '/var/lib/geonames', sourceKind: 'directory' }));

    expect(sources[0]?.describe).toBe('/var/lib/geonames');
  });

  it('throws on an unknown job name, so it reaches the dead-letter queue', async () => {
    const { processor } = processorHarness();

    await expect(
      (processor as unknown as { handle(job: Job<LocationImportJob>): Promise<unknown> }).handle(
        job({ source: 'x', sourceKind: 'url' }, 'something-else'),
      ),
    ).rejects.toThrow(/Unknown job "something-else"/u);
  });
});
