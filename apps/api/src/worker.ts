/**
 * `api-worker` entry point (PDD §16, `AUTH-6`).
 *
 * Drains the two queues the identity module enqueues onto — `erasure` (the
 * nightly 28-day sweep and one-off immediate erasures) and `data-export` (the
 * GDPR/CCPA subject-access builder) — and registers the sweep's schedule.
 * CLAUDE.md's background-work list names both.
 *
 * A **Nest application context**, not an HTTP app, exactly as
 * `notification.ts` is. The processors are ordinary providers, so the container
 * starting is what starts the BullMQ workers; there is no port to listen on,
 * which matches `infra/docker/images.json` giving this image no port.
 *
 * `enableShutdownHooks` is what makes SIGTERM orderly: BullMQ finishes the job
 * in flight rather than losing it, and the Redis, Postgres and Cassandra
 * connections close through the `OnApplicationShutdown` hooks the infra
 * services already implement. Without it a rolling deploy would kill a worker
 * part-way through an erasure and rely on the redelivery to cover it — which
 * works, and leaves an account half-erased in the meantime.
 */

import 'reflect-metadata';

import { Logger as NestLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';

import { ApiWorkerModule } from './api-worker.module.js';

const logger = new NestLogger('api-worker');

const context = await NestFactory.createApplicationContext(ApiWorkerModule, { bufferLogs: true });
// `bufferLogs` holds everything said during boot until a logger is attached, so
// this line is what makes the worker's startup visible at all — without it the
// process runs and says nothing, which is indistinguishable from a hang.
context.useLogger(context.get(Logger));
context.enableShutdownHooks();
logger.log('api-worker started; draining the erasure and data-export queues (AUTH-6).');

// `close()` resolves once every shutdown hook has run, and the process then
// exits on its own because nothing is left holding the event loop open.
await new Promise<void>((resolve) => {
  const stop = (signal: NodeJS.Signals): void => {
    logger.log(`api-worker received ${signal}; draining and exiting.`);
    void context.close().then(resolve, (error: unknown) => {
      logger.error(
        `api-worker shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      resolve();
    });
  };

  // `once`, so a second SIGTERM from an impatient supervisor is left to Node's
  // default handler and kills the process rather than being swallowed.
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
});
