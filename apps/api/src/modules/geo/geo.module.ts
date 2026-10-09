/**
 * `modules/geo` — the location hierarchy, geocoding and regional availability
 * (`GEO-1`, `GEO-2`; PDD §4 `geo`; feature map §4).
 *
 * ## What it exports, and what it deliberately does not
 *
 * Five services: `LocationService` (the hierarchy, point-in-polygon and radius
 * search), `LocationResolver` (`resolveLocation({gps|ip|saved})`),
 * `RegionSettingsService` (timezone/currency/language, which P28's i18n layer
 * consumes), `GeocodingService` and `ServiceAreaService`.
 *
 * It does **not** export `LocationStore` or the two rule classes. A module that
 * could reach the store would eventually write `locations` from outside this
 * folder, and a module that could read `geo_feature_rules` would end up
 * branching on a country — which is the thing CLAUDE.md's absolute prohibitions
 * forbid in the same words. The rules answer exactly one question and they
 * answer it through `can()`.
 *
 * `@Global()`, for the reason `ConfigModule`, `FlagsModule` and
 * `EntitlementModule` are: from P19 onward every module that stores a place
 * needs a `location_id`, and the alternative is twenty identical import lines
 * expressing nothing.
 *
 * ## The middleware is the point of this module in the pipeline
 *
 * `GeoContextMiddleware` puts `{country, city}` on `request.geo`, which
 * `buildEntitlementContext` and `buildFlagContext` have read since P08 and
 * which **nothing wrote until now**. Middleware rather than an interceptor
 * because Nest runs middleware → guards → interceptors and the consumer is a
 * guard; `'{*path}'` rather than `'*'` because Express 5's path-to-regexp v8
 * requires a named wildcard (CLAUDE.md, Backend).
 *
 * Health is excluded: the probes run every few seconds, need no geo context,
 * and a readiness check that read a config row would fail for the wrong reason
 * during a Redis blip.
 *
 * ## `forRoot({ processors })` is the split between two deployables
 *
 * `AppModule` imports it with `processors: false` — the resolver, the
 * middleware, the endpoints and `LocationImportEnqueuer`, which puts a job on a
 * queue this process does not drain. `ApiWorkerModule` imports it with
 * `processors: true`, which adds `GeoImportProcessor` **and**
 * `BullModule.registerQueue`. That `registerQueue` is what pulls in the
 * explorer that turns a `@Processor()` into a running BullMQ worker; without it
 * every import job waits forever and nothing says so.
 */

import { BullModule } from '@nestjs/bullmq';
import {
  Global,
  Module,
  RequestMethod,
  type DynamicModule,
  type MiddlewareConsumer,
  type NestModule,
  type Provider,
} from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { GEO_FETCH } from './geo.constants.js';
import { GeoController } from './geo.controller.js';
import { GeoFeatureRuleRow } from './entities/geo-feature-rule.entity.js';
import { LocationRow } from './entities/location.entity.js';
import { ServiceAreaRow } from './entities/service-area.entity.js';
import { GeocodingService } from './geocoding/geocoding.service.js';
import { GeoImportProcessor } from './import/geo-import.processor.js';
import { LocationImportEnqueuer } from './import/location-import.enqueuer.js';
import { LocationImportService } from './import/location-import.service.js';
import { IpGeolocationService } from './ip/ip-geolocation.service.js';
import { AdminLocationsController } from './locations/admin-locations.controller.js';
import { LocationService } from './locations/location.service.js';
import { LocationStore } from './locations/location.store.js';
import { RegionSettingsService } from './region/region-settings.service.js';
import { GeoContextMiddleware } from './resolve/geo-context.middleware.js';
import { LocationResolver } from './resolve/location-resolver.service.js';
import { AdminGeoRulesController } from './rules/admin-geo-rules.controller.js';
import { GeoFeatureRuleHook } from './rules/geo-feature.hook.js';
import { GeoFeatureRuleService } from './rules/geo-feature-rule.service.js';
import { AdminServiceAreasController } from './service-areas/admin-service-areas.controller.js';
import { BusinessServiceAreasController } from './service-areas/business-service-areas.controller.js';
import { ServiceAreaService } from './service-areas/service-area.service.js';
import { GeoStagingSeedContributor } from './staging-seed.contributor.js';
import { TravelCatalogService } from './travel/travel-catalog.service.js';
import { TravelCityRow } from './travel/travel-city.entity.js';
import {
  AdminTravelCitiesController,
  TravelCitiesController,
} from './travel/travel-cities.controller.js';

/** The queue this module drains, and therefore what `api-worker` registers. */
export const GEO_QUEUE_NAMES = ['geo-import'] as const;

/** The classes only the worker instantiates. */
const PROCESSORS: Provider[] = [GeoImportProcessor];

export interface GeoModuleOptions {
  /**
   * Whether this process *drains* the import queue, or only enqueues onto it.
   *
   * True in `api-worker`; false in `api-core`, which must not hold a BullMQ
   * worker open for a job that downloads several megabytes and writes tens of
   * thousands of rows.
   */
  readonly processors: boolean;
}

@Global()
@Module({})
export class GeoModule implements NestModule {
  static forRoot(options: GeoModuleOptions): DynamicModule {
    return {
      module: GeoModule,
      imports: [
        TypeOrmModule.forFeature([LocationRow, GeoFeatureRuleRow, ServiceAreaRow, TravelCityRow]),
        // See the header: this is what registers BullModule's explorer, and the
        // explorer is what turns a `@Processor()` provider into a running worker.
        ...(options.processors
          ? [BullModule.registerQueue(...GEO_QUEUE_NAMES.map((name) => ({ name })))]
          : []),
      ],
      controllers: [
        GeoController,
        AdminLocationsController,
        AdminGeoRulesController,
        AdminServiceAreasController,
        BusinessServiceAreasController,
        // P70 · `GEO-3`. The Travel Mode catalogue, public list and admin manager.
        TravelCitiesController,
        AdminTravelCitiesController,
      ],
      providers: [
        LocationStore,
        LocationService,
        RegionSettingsService,
        IpGeolocationService,
        LocationResolver,
        GeocodingService,
        GeoFeatureRuleService,
        // Registers itself into `GeoEligibilityRegistry` in its own
        // `onModuleInit` — the contributor pattern, so `can()` never imports
        // this module.
        GeoFeatureRuleHook,
        // P41 · TASK-041a. The pilot region, for a staging environment that has not
        // run the GeoNames import — a `StagingSeedRegistry` contributor.
        GeoStagingSeedContributor,
        ServiceAreaService,
        // P70 · `GEO-3`. The Travel Mode catalogue; exported for `modules/profile`.
        TravelCatalogService,
        LocationImportService,
        LocationImportEnqueuer,
        GeoContextMiddleware,
        {
          // A token rather than the adapters reaching for `globalThis.fetch`,
          // so a unit test binds four lines in place of a network.
          provide: GEO_FETCH,
          useValue: globalThis.fetch.bind(globalThis),
        },
        ...(options.processors ? PROCESSORS : []),
      ],
      exports: [
        LocationService,
        LocationResolver,
        RegionSettingsService,
        GeocodingService,
        ServiceAreaService,
        TravelCatalogService,
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(GeoContextMiddleware)
      // `health` and `metrics` run every few seconds and need no geo context.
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
