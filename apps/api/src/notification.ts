/**
 * `notification-worker` entry point (PDD §16, `NOT-1`).
 *
 * Drains the five notification queues: the dispatch queue that turns one trigger
 * into rendered per-channel messages, and the four channel queues that hand them
 * to a provider.
 *
 * A **Nest application context**, not an HTTP app. The processors are ordinary
 * providers, so the container starting is what starts the BullMQ workers; there
 * is no port to listen on, which matches `infra/docker/images.json` giving this
 * image no port and `api.Dockerfile` setting `HEALTHCHECK NONE`.
 *
 * `enableShutdownHooks` is what makes SIGTERM orderly: BullMQ finishes the job
 * in flight rather than losing it, the SMTP pool closes, and the Redis and
 * Cassandra connections shut down through the `OnApplicationShutdown` hooks the
 * infra services already implement. Without it a rolling deploy would kill a
 * worker mid-delivery and rely on the redelivery to cover it — which works, and
 * sends a second email.
 */

import 'reflect-metadata';

import { Logger as NestLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';

import { NotificationWorkerModule } from './notification-worker.module.js';

const logger = new NestLogger('notification-worker');

const context = await NestFactory.createApplicationContext(NotificationWorkerModule, {
  bufferLogs: true,
});
// `bufferLogs` holds everything said during boot until a logger is attached, so
// this line is what makes the worker's startup visible at all — without it the
// process runs and says nothing, which is indistinguishable from a hang.
// `LoggingModule` provides the same pino logger `api-core` uses, so a worker's
// lines are the same JSON shape the collector already parses.
context.useLogger(context.get(Logger));
context.enableShutdownHooks();
logger.log('notification-worker started; draining the PDD §12 delivery queues.');

// `close()` resolves once every shutdown hook has run, and the process then
// exits on its own because nothing is left holding the event loop open.
await new Promise<void>((resolve) => {
  const stop = (signal: NodeJS.Signals): void => {
    logger.log(`notification-worker received ${signal}; draining and exiting.`);
    void context.close().then(resolve, (error: unknown) => {
      logger.error(
        `notification-worker shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      resolve();
    });
  };

  // `once`, so a second SIGTERM from an impatient supervisor is left to Node's
  // default handler and kills the process rather than being swallowed.
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
});
