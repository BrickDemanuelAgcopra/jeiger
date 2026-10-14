/**
 * Rate limiting (`@nestjs/throttler`).
 *
 * Exactly one throttler is registered, named `default`; the strict buckets are
 * per-route overrides of it (see `throttle-buckets.ts` for why).
 *
 * The tracker is the client IP. Behind the NGINX ingress that means
 * `app.set('trust proxy', …)` has to be set for `req.ip` to be the caller
 * rather than the ingress — done in `main.ts`; without it every user in the
 * cluster would share one bucket.
 *
 * **Storage is Redis** (`RedisThrottlerStorage`, TASK-109a2), so a limit holds
 * across every api-core pod rather than being multiplied by the replica count,
 * as it was until the TASK-109a audit. A root with no Redis connection (a
 * probe app) keeps the package's in-memory storage, and a Redis outage falls
 * back to it per call — see the storage for why neither open nor closed.
 */

import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';

import { REDIS_TOKENS } from '../infra/redis/redis.constants.js';
import { RedisThrottlerStorage, type RedisScriptRunner } from './redis-throttler.storage.js';
import { THROTTLE_BUCKETS } from './throttle-buckets.js';

@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [{ token: REDIS_TOKENS.cache, optional: true }],
      useFactory: (redis: RedisScriptRunner | undefined) => ({
        throttlers: [{ name: 'default', ...THROTTLE_BUCKETS.default }],
        // Tells the client how much budget is left; also what makes a 429
        // debuggable from a browser network tab.
        setHeaders: true,
        ...(redis === undefined ? {} : { storage: new RedisThrottlerStorage(redis) }),
      }),
    }),
  ],
})
export class ThrottlingModule {}
