/**
 * TASK-108j · `db:migrate:search` boots a graph that does no queue work.
 *
 * The script booted `IndexerModule` until v0.6.0-rc.4, and the staging pre-run
 * showed what that costs: the migration hook upserted the indexer's daily
 * schedules and its processor took a due `search.related-queries` job, then
 * dead-lettered it as the context closed. `EnsureIndexesModule` is the graph
 * that puts templates and nothing else; this holds it to that.
 *
 * Three ways a Nest graph does queue or stream work, and the probe asks for all
 * three: a BullMQ worker (`WorkerHost`, which `JeigerWorkerHost` extends), a
 * schedule (anything that can reach `QueueService` — `IndexerScheduler` is one),
 * and a change-data-capture consumer (an `@OnDomainEvent` method, which joins a
 * consumer group the moment the event bus discovers it).
 *
 * The probe is run against `IndexerModule` too, so a probe that could find
 * nothing would fail here rather than pass vacuously.
 *
 * `compile()`, as `composition-roots.test.ts` does: every provider is built and
 * no bootstrap hook runs, so no store is needed.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { getQueueToken, WorkerHost } from '@nestjs/bullmq';
import { type Type } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, MetadataScanner } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { DOMAIN_EVENT_DECORATOR } from '../../../src/infra/event-bus/on-domain-event.decorator.js';
import { QueueService } from '../../../src/infra/queue/queue.service.js';
import { IndexerModule } from '../../../src/indexer.module.js';
import { SearchIndexService } from '../../../src/modules/search/index/search-index.service.js';
import { EnsureIndexesModule } from '../../../src/modules/search/scripts/ensure-indexes.module.js';

const SCRIPT = resolve(
  import.meta.dirname,
  '../../../src/modules/search/scripts/ensure-indexes.ts',
);

let compiled: TestingModule | undefined;

afterEach(async () => {
  await compiled?.close();
  compiled = undefined;
});

function resolves(moduleRef: TestingModule, token: unknown): boolean {
  try {
    moduleRef.get(token as Type, { strict: false });
    return true;
  } catch {
    return false;
  }
}

/** Every piece of queue or stream work `root` would start, by name. */
async function queueWorkOf(root: Type): Promise<string[]> {
  compiled = await Test.createTestingModule({ imports: [root, DiscoveryModule] }).compile();
  const discovery = compiled.get(DiscoveryService);
  const scanner = new MetadataScanner();
  const found = new Set<string>();

  for (const wrapper of discovery.getProviders()) {
    const instance: unknown = wrapper.instance;
    if (instance === null || typeof instance !== 'object') continue;
    if (instance instanceof WorkerHost) found.add(`worker ${wrapper.name}`);
    for (const method of scanner.getAllMethodNames(Object.getPrototypeOf(instance))) {
      const handler: unknown = Reflect.get(instance, method);
      if (typeof handler !== 'function') continue;
      if (discovery.getMetadataByDecorator(DOMAIN_EVENT_DECORATOR, wrapper, method) !== undefined) {
        found.add(`consumer ${wrapper.name}.${method}`);
      }
    }
  }
  if (resolves(compiled, QueueService)) found.add('QueueService');
  if (resolves(compiled, getQueueToken('indexer'))) found.add('queue indexer');
  return [...found].toSorted();
}

describe('EnsureIndexesModule (TASK-108j)', () => {
  it('registers no worker, no schedule and no consumer', async () => {
    expect(await queueWorkOf(EnsureIndexesModule)).toEqual([]);
  }, 60_000);

  it('still builds the service that puts the templates', async () => {
    compiled = await Test.createTestingModule({ imports: [EnsureIndexesModule] }).compile();
    expect(compiled.get(SearchIndexService)).toBeInstanceOf(SearchIndexService);
  }, 60_000);

  it("the probe finds the indexer's queue work in IndexerModule", async () => {
    const work = await queueWorkOf(IndexerModule);
    expect(work).toEqual(
      expect.arrayContaining([
        'QueueService',
        'queue indexer',
        'worker IndexerProcessor',
        expect.stringMatching(/^consumer SearchCdcConsumer\./),
      ]),
    );
  }, 60_000);

  it('is the root the script boots', () => {
    const script = readFileSync(SCRIPT, 'utf8');
    expect(script).toMatch(/createApplicationContext\(EnsureIndexesModule\b/);
    expect(script).not.toMatch(/from '[^']*indexer\.module\.js'/);
  });
});
