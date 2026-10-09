/**
 * White-label brands (TASK-107a · `MON-4`; ADR-011). See [README](README.md).
 *
 * What it needs from others arrives through `@Global()` providers —
 * `BRAND_PARTNERS` (the partner registry), `BRAND_REVENUE` and
 * `BRAND_REV_SHARE` (commerce), `ConfigStore`, `FlagsService`,
 * `AuditService`, `RbacService` and the `cache` Redis role — so it imports
 * nothing and exports nothing: the request's brand reaches every other module
 * through `common/brand-scope.ts`, never through an injected service.
 *
 * Composition root: `app.module.ts` alone. Only `api-core` serves requests, so
 * only it resolves a request's brand; no worker has a job here.
 */

import { Module, RequestMethod, type MiddlewareConsumer, type NestModule } from '@nestjs/common';

import { AdminBrandPayoutsController } from './admin-brand-payouts.controller.js';
import { AdminBrandsController } from './admin-brands.controller.js';
import { BrandContextMiddleware } from './brand-context.middleware.js';
import { BrandController } from './brand.controller.js';
import { BrandDirectory } from './brand-directory.service.js';
import { BrandDomainsService } from './brand-domains.service.js';
import { BrandSettingsService } from './brand-settings.service.js';
import { BrandsService } from './brands.service.js';
import { BrandsStore } from './brands.store.js';
import { DOMAIN_TXT_RESOLVER } from './brands.types.js';
import { BusinessBrandsController } from './business-brands.controller.js';
import { systemTxtResolver } from './dns-txt.resolver.js';

@Module({
  controllers: [
    AdminBrandsController,
    AdminBrandPayoutsController,
    BusinessBrandsController,
    BrandController,
  ],
  providers: [
    BrandsStore,
    BrandDirectory,
    BrandsService,
    BrandDomainsService,
    BrandSettingsService,
    BrandContextMiddleware,
    { provide: DOMAIN_TXT_RESOLVER, useValue: systemTxtResolver },
  ],
})
export class BrandsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(BrandContextMiddleware)
      // The probes run every few seconds and are no storefront's (GeoModule's exclusions).
      // `version: '1'` because the routes are URI-versioned (`defaultVersion: '1'`):
      // without it Nest builds `/api/health/…`, which never matched `/api/v1/health/live`,
      // so a store outage failed the liveness probe through this middleware (TASK-108).
      .exclude(
        { path: 'health/{*rest}', method: RequestMethod.ALL, version: '1' },
        { path: 'metrics', method: RequestMethod.ALL, version: '1' },
      )
      .forRoutes({ path: '{*path}', method: RequestMethod.ALL });
  }
}
