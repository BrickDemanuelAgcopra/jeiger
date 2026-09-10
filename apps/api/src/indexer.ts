/**
 * `indexer` entry point (PDD §16, §11).
 *
 * Consumes the change-data-capture streams and maintains every OpenSearch index,
 * drains the `indexer` queue's rebuilds, and runs the daily re-expansion of
 * opening hours. All three are work PDD §16 keeps out of `api-core`.
 *
 * A **Nest application context**, not an HTTP app, exactly as `worker.ts` and
 * `notification.ts` are. The event-bus registry and the BullMQ processor are
 * ordinary providers, so the container starting is what starts them; there is no
 * port to listen on, which matches `infra/docker/images.json` giving this image
 * none.
 *
 * `enableShutdownHooks` is what makes SIGTERM orderly: the consumer stops
 * reading and lets its in-flight messages be redelivered rather than
 * acknowledging work it did not finish, BullMQ completes the job in flight, and
 * the Postgres, Redis and OpenSearch connections close through the
 * `OnApplicationShutdown` hooks the infra services already implement.
 *
 * This file replaces the placeholder `worker-entrypoint.ts` stood in with, and
 * that file is gone: `indexer` was the last of the three roles still using it.
 */

import 'reflect-metadata';

import { Logger as NestLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';

import { IndexerModule } from './indexer.module.js';

const logger = new NestLogger('indexer');

const context = await NestFactory.createApplicationContext(IndexerModule, { bufferLogs: true });
// `bufferLogs` holds everything said during boot until a logger is attached, so
// this line is what makes the indexer's startup visible at all — without it the
// process runs and says nothing, which is indistinguishable from a hang.
context.useLogger(context.get(Logger));
context.enableShutdownHooks();
logger.log('indexer started; consuming the CDC streams and draining the indexer queue (PDD §11).');

// `close()` resolves once every shutdown hook has run, and the process then
// exits on its own because nothing is left holding the event loop open.
await new Promise<void>((resolve) => {
  const stop = (signal: NodeJS.Signals): void => {
    logger.log(`indexer received ${signal}; draining and exiting.`);
    void context.close().then(resolve, (error: unknown) => {
      logger.error(
        `indexer shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      resolve();
    });
  };

  // `once`, so a second SIGTERM from an impatient supervisor is left to Node's
  // default handler and kills the process rather than being swallowed.
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
});
