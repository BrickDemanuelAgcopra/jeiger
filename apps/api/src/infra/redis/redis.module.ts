/**
 * The three Redis connections, as global providers.
 *
 * Global because almost every later module needs one — `identity` sessions,
 * `entitlement` cache, `feed` masonry seed, `notification` throttles, the
 * queue and the event bus — and threading an import through twenty-eight
 * modules would only restate that fact more verbosely.
 *
 * Connections are created eagerly but **not awaited**: ioredis connects in the
 * background and queues commands issued before the socket is up. That is what
 * lets the process boot while Redis is still starting, and it is why readiness
 * — not the boot sequence — is what keeps traffic away from a pod that cannot
 * reach its stores (see `health.controller.ts`).
 */

import { Global, Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import type { Redis } from 'ioredis';

import { REDIS_ROLES, REDIS_TOKENS } from './redis.constants.js';
import { RedisHealthIndicator } from './redis.health.js';
import { RedisRegistry } from './redis.registry.js';

const connectionProviders = REDIS_ROLES.map((role) => ({
  provide: REDIS_TOKENS[role],
  inject: [RedisRegistry],
  useFactory: (registry: RedisRegistry): Redis => registry.get(role),
}));

const connectionTokens = REDIS_ROLES.map((role) => REDIS_TOKENS[role]);

@Global()
@Module({
  imports: [TerminusModule],
  providers: [RedisRegistry, ...connectionProviders, RedisHealthIndicator],
  exports: [RedisRegistry, ...connectionTokens, RedisHealthIndicator],
})
export class RedisModule {}
