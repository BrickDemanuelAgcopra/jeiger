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
 * `EntitlementModule` (PDD §4 `entitlement`, §6) comes first among the domain
 * modules and holds only registries until P14: `GeoEligibilityRegistry` for
 * PDD §6 step 2 and `ModeEligibilityRegistry` for step 3. It is listed before
 * `ConfigModule` and `ProfileModule` because both of them register a hook into
 * it at boot, and a composition root that reads in dependency order is one
 * fewer thing to reason about during an incident.
 *
 * `ConfigModule` (PDD §4 `config`) comes after `InfraModule` because it takes a
 * repository and a Redis connection from it, and before every other domain
 * module because they read their product rules through its `ConfigStore` —
 * `@Global()`, so none of them has to import it. As of P13 it also carries the
 * RBAC engine (`CFG-2`) and the eligibility rules (`AUTH-7`), which is why
 * `IdentityModule` below it can build `Principal.roles` and why every
 * `@AdminOnly()` route is now gated by something real. `FlagsModule` (PDD §4 `flags`)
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
 * `IdentityModule` (PDD §4 `identity`, §15) depends on all three above it:
 * product rules through `ConfigStore`, the Account templates through
 * `NotificationsService`. It is `@Global()` in turn because the `JwtAuthGuard`
 * registered below runs on every request and has to resolve `IdentityService`
 * from this composition root — which is also why the guard is no longer a
 * placeholder as of P10.
 *
 * It is imported with `processors: false`, for the same reason
 * `NotificationModule` is. `api-core` *enqueues* the `AUTH-6` erasure and export
 * jobs — one `add()` inside the request that caused them — and PDD §16 makes
 * `api-worker` the deployable that runs them, so an API replica holds neither
 * BullMQ worker and does not register the nightly schedule for work it would
 * not drain. `api-worker.module.ts` is the other half.
 *
 * `BusinessModule` (PDD §4 `business`) is opened by P13 with one slice: feature
 * map §38's business team, which is a `user_roles` surface rather than a
 * business one. P19 fills it in. It injects `RbacService` from `ConfigModule`
 * and holds no table of its own.
 *
 * `ProfileModule` (PDD §4 `profile`) holds one thing until P18:
 * the `AUTH-5` Date Mode toggle, whose precondition is `Principal.phoneVerified`
 * — a field `IdentityModule` puts on `request.user`, which is why it comes after
 * it and reads `users` never.
 *
 * `GeoModule` (PDD §4 `geo`) is what finally writes `request.geo`, which
 * `buildEntitlementContext` and `buildFlagContext` have read since P08 and which
 * nothing populated until now — so `ctx.country` was always `undefined` and every
 * country-scoped flag target and eligibility rule resolved against an unlocatable
 * caller. It registers `GeoContextMiddleware` on every route but the probes, and
 * contributes a second hook to `GeoEligibilityRegistry` (PDD §6 step 2) for
 * `geo_feature_rules`. It is imported with `processors: false`: `api-core`
 * *enqueues* the GeoNames import and `api-worker` runs it (PDD §16).
 *
 * `TaxonomyModule` (PDD §4 `taxonomy`) is the vocabulary every module from P19
 * onward files something under, and it contributes the *second* hook to
 * `ModeEligibilityRegistry` (PDD §6 step 3) — `TAX-4`'s per-category feature
 * eligibility, which is the other example PDD §6 gives for that step. It comes
 * after `ProfileModule` because both register into that registry and the order
 * a console lists them in should read the way the pipeline does. It ships with
 * `category_feature_eligibility` empty, so nothing it adds changes a single
 * `can()` answer until an administrator writes a rule.
 *
 * All three global guards are registered here rather than in `main.ts` because
 * they have dependencies (`Reflector`, the throttler storage, `CaptchaService`)
 * and so must come from the container. Order matters: Nest runs `APP_GUARD`
 * providers in declaration order, so the rate limiter answers before the
 * authenticator — an unauthenticated flood is rejected without the cost of a
 * token verification, and a 429 does not become a 401 that tells an attacker
 * nothing — and the authenticator answers before the CAPTCHA check, so an
 * unauthenticated request to a protected route costs a 401 rather than a round
 * trip to Cloudflare.
 */

import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';

import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { EnvModule } from './env/env.module.js';
import { HealthModule } from './health/health.module.js';
import { InfraModule } from './infra/infra.module.js';
import { LoggingModule } from './logging/logging.module.js';
import { BusinessModule } from './modules/business/business.module.js';
import { ConfigModule } from './modules/config/config.module.js';
import { ContentModule } from './modules/content/content.module.js';
import { EntitlementModule } from './modules/entitlement/entitlement.module.js';
import { FlagsModule } from './modules/flags/flags.module.js';
import { GeoModule } from './modules/geo/geo.module.js';
import { CaptchaGuard } from './modules/identity/captcha/captcha.guard.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { NotificationModule } from './modules/notification/notification.module.js';
import { ProfileModule } from './modules/profile/profile.module.js';
import { TaxonomyModule } from './modules/taxonomy/taxonomy.module.js';
import { ThrottlingModule } from './security/throttling.module.js';

@Module({
  imports: [
    EnvModule,
    LoggingModule,
    ThrottlingModule,
    InfraModule,
    EntitlementModule.forRoot({ processors: false }),
    ConfigModule,
    FlagsModule,
    NotificationModule.forRoot({ processors: false }),
    IdentityModule.forRoot({ processors: false }),
    ProfileModule,
    TaxonomyModule,
    GeoModule.forRoot({ processors: false }),
    // `processors: false`: `api-core` accepts a video and enqueues it. Only
    // `api-worker` ships ffmpeg and drains the queue.
    ContentModule.forRoot({ processors: false }),
    BusinessModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: CaptchaGuard },
  ],
})
export class AppModule {}
