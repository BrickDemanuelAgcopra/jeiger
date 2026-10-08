/**
 * SDK licensing (TASK-107c · `MON-4`; PDD §4 `monetization`; ADR-172). See
 * [README](README.md).
 *
 * Split along the deployables (the public API's shape):
 *
 * - `SdkDataModule` — the store and the `AUTH-6` contributor, in **both**
 *   `api-core` and `api-worker`;
 * - `SdkModule` — the licence manager, the licensee's routes and the engine
 *   gateway. `api-core` only;
 * - `SdkJobsModule` — the minutely meter flush, the hourly rollup and the
 *   hourly billing run (TASK-107d). `api-worker` only.
 *
 * What it injects from elsewhere is `@Global()` only: `SDK_LICENSEES` (the
 * partner registry, `affiliates/`), `FlagsService`, `ConfigStore`,
 * `AuditService`, `RbacService` and the `cache` Redis role — and, for billing
 * (TASK-107d), `SDK_BILLING` (commerce), `FEE_ENGINE` and `BusinessService`.
 */

import { Module } from '@nestjs/common';

import { AdminSdkInvoicesController } from './admin-sdk-invoices.controller.js';
import { AdminSdkController } from './admin-sdk.controller.js';
import { SdkInvoicesService } from './billing/sdk-invoices.service.js';
import { SdkPaymentListener } from './billing/sdk-payment.listener.js';
import { BusinessSdkController } from './business-sdk.controller.js';
import { SdkEnginesService } from './engines/sdk-engines.service.js';
import { SdkCallerResolver } from './gateway/sdk-caller.resolver.js';
import { SdkKeyGuard, SdkMeterInterceptor } from './gateway/sdk-key.guard.js';
import { SdkMeterService } from './gateway/sdk-meter.service.js';
import { SdkRateLimiterService } from './gateway/sdk-rate-limiter.service.js';
import { SdkDataModule } from './sdk-data.module.js';
import { SdkEnginesController } from './sdk-engines.controller.js';
import { SdkKeysService } from './sdk-keys.service.js';
import { SdkLicencesService } from './sdk-licences.service.js';
import { SdkUsageService } from './sdk-usage.service.js';

@Module({
  imports: [SdkDataModule],
  controllers: [
    AdminSdkController,
    AdminSdkInvoicesController,
    BusinessSdkController,
    SdkEnginesController,
  ],
  providers: [
    SdkLicencesService,
    SdkKeysService,
    SdkUsageService,
    SdkEnginesService,
    SdkCallerResolver,
    SdkRateLimiterService,
    SdkMeterService,
    SdkKeyGuard,
    SdkMeterInterceptor,
    SdkInvoicesService,
    SdkPaymentListener,
  ],
})
export class SdkModule {}
