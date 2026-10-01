/**
 * The public API (P91 · TASK-091a · `INT-1`, `MON-3`; PDD §4 files "API
 * metering" under `monetization`; ADR-118).
 *
 * Three modules, split along the deployables (the P65/P90a rule):
 *
 * - `PublicApiDataModule` — the store and the `AUTH-6` contributor, in **both**
 *   `api-core` and `api-worker`, because an erasure runs in the worker and a
 *   module absent there is a module whose rows survive one.
 * - `PublicApiModule` — the gateway, the developer portal, the docs and the
 *   admin console. `api-core` only.
 * - `PublicApiJobsModule` — the minutely meter flush, the hourly rollup (and its
 *   usage alerts), the billing run and the abuse scan. `api-worker` only.
 * - `PublicApiBillingModule` (P91b) — invoices, the billing member and the
 *   `api.payment.updated` listener, in **both** roots.
 *
 * `MonetizationModule` stays `@Global()` and free of imports; this lives beside
 * it rather than inside it so the fee engine every module asks does not pull
 * `ServicesModule` into every composition root.
 *
 * What it injects from elsewhere is ports and `@Global()` services only:
 * `BUSINESS_PUBLIC_API`, `SERVICE_PROVIDERS` (business, `@Global()`),
 * `PUBLIC_EVENTS` (event, `@Global()`), `NETWORK_API_OWNERS` (group, `@Global()`,
 * P100h), `BUSINESS_LEADS` (services — a static
 * module, imported, so Nest shares its instance), `FEE_ENGINE`,
 * `EntitlementResolver`, `RbacService`, `ConfigStore`, `AuditService` — and, from
 * P91b, `API_BILLING` (commerce), `TRUST_DETECTIONS` (trust) and
 * `NotificationsService`.
 */

import { Module } from '@nestjs/common';

import { ServicesModule } from '../../services/services.module.js';
import { ApiAccessService } from './access/api-access.service.js';
import { ApplicationService } from './applications/application.service.js';
import { AdminApiBillingController } from './controllers/admin-api-billing.controller.js';
import { AdminApiController } from './controllers/admin-api.controller.js';
import { DeveloperBillingController } from './controllers/developer-billing.controller.js';
import { DeveloperDocsController } from './controllers/developer-docs.controller.js';
import { DeveloperController } from './controllers/developer.controller.js';
import { NetworkDeveloperBillingController } from './controllers/network-developer-billing.controller.js';
import { NetworkDeveloperController } from './controllers/network-developer.controller.js';
import { PublicApiController } from './controllers/public-api.controller.js';
import { PublicOauthController } from './controllers/public-oauth.controller.js';
import { CredentialService } from './credentials/credential.service.js';
import { ApiCallerResolver } from './gateway/api-caller.resolver.js';
import { ApiKeyGuard, MeterInterceptor } from './gateway/api-key.guard.js';
import { OauthTokenService } from './gateway/oauth-token.service.js';
import { RateLimiterService } from './gateway/rate-limiter.service.js';
import { ApiPlanService } from './plans/api-plan.service.js';
import { PublicApiBillingModule } from './public-api-billing.module.js';
import { PublicApiDataModule } from './public-api-data.module.js';
import { PublicResourcesService } from './resources/public-resources.service.js';
import { MeterService } from './usage/meter.service.js';
import { UsageReadService } from './usage/usage-read.service.js';

@Module({
  imports: [PublicApiDataModule, PublicApiBillingModule, ServicesModule],
  controllers: [
    PublicApiController,
    PublicOauthController,
    DeveloperController,
    DeveloperBillingController,
    DeveloperDocsController,
    // P100h · `NET-1`: a Pro Network's applications, credentials and billing (q922).
    NetworkDeveloperController,
    NetworkDeveloperBillingController,
    AdminApiController,
    AdminApiBillingController,
  ],
  providers: [
    ApiAccessService,
    ApiPlanService,
    ApplicationService,
    CredentialService,
    OauthTokenService,
    RateLimiterService,
    ApiCallerResolver,
    ApiKeyGuard,
    MeterInterceptor,
    MeterService,
    PublicResourcesService,
    UsageReadService,
  ],
})
export class PublicApiModule {}
