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
 * Storage is in-memory, so limits are per-pod. The shared Redis storage lands
 * with `RedisModule` in P05 (TASK-005); until then a limit is effectively
 * multiplied by the replica count, which is noted rather than papered over.
 */

import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';

import { THROTTLE_BUCKETS } from './throttle-buckets.js';

@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ...THROTTLE_BUCKETS.default }],
      // Tells the client how much budget is left; also what makes a 429
      // debuggable from a browser network tab.
      setHeaders: true,
    }),
  ],
})
export class ThrottlingModule {}
