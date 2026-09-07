/**
 * BullMQ, on the `queue`-role Redis connection (CLAUDE.md, Background work).
 *
 * `BullModule.forRootAsync` supplies the shared configuration every
 * `@Processor()` registered by a later prompt inherits: the same connection and
 * the same key prefix as `QueueService` uses to enqueue, so a producer and its
 * worker cannot end up addressing different key spaces.
 *
 * Global, because settlement, notification, reminder, forfeit, indexer, media,
 * quota and erasure work is produced from eight different modules.
 */

import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';

import { REDIS_TOKENS } from '../redis/redis.constants.js';
import type { RedisConnection } from '../redis/redis.types.js';
import { QUEUE_KEY_PREFIX } from './queue.constants.js';
import { QueueService } from './queue.service.js';

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [REDIS_TOKENS.queue],
      useFactory: (connection: RedisConnection) => ({
        connection,
        prefix: QUEUE_KEY_PREFIX,
      }),
    }),
  ],
  providers: [QueueService],
  exports: [BullModule, QueueService],
})
export class QueueModule {}
