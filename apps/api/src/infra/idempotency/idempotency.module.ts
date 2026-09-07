/**
 * The `Idempotency-Key` interceptor, registered globally.
 *
 * Global rather than opt-in per controller: a mutating endpoint that forgets to
 * opt in is exactly the endpoint that will double-charge someone. The
 * interceptor is inert on requests that carry no key, so the cost of applying
 * it everywhere is one `Set.has` per request.
 *
 * Endpoints where the header is *mandatory* say so with
 * `@RequiresIdempotencyKey()` (CLAUDE.md: payment and invitation endpoints).
 */

import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';

import { IdempotencyInterceptor } from './idempotency.interceptor.js';

@Module({
  providers: [{ provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor }],
})
export class IdempotencyModule {}
