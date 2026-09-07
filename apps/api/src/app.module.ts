/**
 * The composition root.
 *
 * Only cross-cutting concerns live here. The 28 PDD §4 domain modules are
 * scaffolded under `src/modules/` and each is imported by its own prompt; they
 * communicate through service interfaces or domain events on Redis Streams and
 * never import one another's repositories (CLAUDE.md, Backend).
 *
 * `InfraModule` comes before `HealthModule` because the readiness probe checks
 * the store indicators the infra modules provide, and it is the only import
 * here that reaches outside the process. It registers the global
 * `IdempotencyInterceptor` as well — the mutating-request protection has to be
 * in place before any controller that charges a card exists, not after.
 *
 * `ConfigModule` (PDD §4 `config`) comes after `InfraModule` because it takes a
 * repository and a Redis connection from it, and before every other domain
 * module because they read their product rules through its `ConfigStore` —
 * `@Global()`, so none of them has to import it. `FlagsModule` (PDD §4 `flags`)
 * follows it for the same two reasons one layer up: it writes `admin_audit`
 * through `ConfigModule`'s `AuditService`, and every gated action reads it as
 * step 1 of the PDD §6 pipeline. `NotificationModule` (PDD §4 `notification`,
 * §12) follows both: it reads its rules through `ConfigStore`, audits template
 * edits through `AuditService`, and is `@Global()` because every module from
 * P10 onward announces something through it.
 *
 * `NotificationModule` is imported with `processors: false`. `api-core`
 * *triggers* notifications — one enqueue, inside the request that caused them —
 * and PDD §16 makes `notification-worker` the deployable that delivers them, so
 * an API replica has no reason to hold an SMTP pool and five BullMQ workers
 * open. `notification-worker.module.ts` is the other half.
 *
 * `IdentityModule` (PDD §4 `identity`, §15) comes last of the domain modules
 * because it depends on all three: product rules through `ConfigStore`, and the
 * four Account templates through `NotificationsService`. It is `@Global()` in
 * turn because the `JwtAuthGuard` registered below runs on every request and
 * has to resolve `IdentityService` from this composition root — which is also
 * why the guard is no longer a placeholder as of P10.
 *
 * Both global guards are registered here rather than in `main.ts` because they
 * have dependencies (`Reflector`, the throttler storage) and so must come from
 * the container. Order matters: Nest runs `APP_GUARD` providers in declaration
 * order, so the rate limiter answers before the authenticator — an unauthenticated
 * flood is rejected without the cost of a token verification, and a 429 does not
 * become a 401 that tells an attacker nothing.
 */

import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';

import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { EnvModule } from './env/env.module.js';
import { HealthModule } from './health/health.module.js';
import { InfraModule } from './infra/infra.module.js';
import { LoggingModule } from './logging/logging.module.js';
import { ConfigModule } from './modules/config/config.module.js';
import { FlagsModule } from './modules/flags/flags.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { NotificationModule } from './modules/notification/notification.module.js';
import { ThrottlingModule } from './security/throttling.module.js';

@Module({
  imports: [
    EnvModule,
    LoggingModule,
    ThrottlingModule,
    InfraModule,
    ConfigModule,
    FlagsModule,
    NotificationModule.forRoot({ processors: false }),
    IdentityModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AppModule {}
