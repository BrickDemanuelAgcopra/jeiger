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
 * - `SdkJobsModule` — the minutely meter flush and the hourly rollup.
 *   `api-worker` only.
 *
 * What it injects from elsewhere is `@Global()` only: `SDK_LICENSEES` (the
 * partner registry, `affiliates/`), `FlagsService`, `ConfigStore`,
 * `AuditService`, `RbacService` and the `cache` Redis role.
 */

import { Module } from '@nestjs/common';

import { AdminSdkController } from './admin-sdk.controller.js';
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
  controllers: [AdminSdkController, BusinessSdkController, SdkEnginesController],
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
  ],
})
export class SdkModule {}
