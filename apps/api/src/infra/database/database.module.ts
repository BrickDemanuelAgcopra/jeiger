/**
 * PostgreSQL + PostGIS — the transactional truth (PDD §5.1, ADR-001).
 *
 * `TypeOrmModule.forRootAsync` is layered over the same `DataSource` this
 * module has always owned, which is the shape ADR-001 anticipated for "the
 * prompt that adds the first entity" (P07). What it buys is
 * `TypeOrmModule.forFeature([…])` and `@InjectRepository` in the domain
 * modules; what it must not buy is a boot that fails when the database is down.
 *
 * **`manualInitialization: true` is load-bearing.** Without it
 * `TypeOrmCoreModule.createDataSourceFactory` calls `initialize()` on the
 * DataSource it built and retries ten times before giving up, so a database
 * blip would crash-loop every replica — the failure mode `DatabaseService`
 * exists to avoid. With it, the provider hands back an unconnected DataSource
 * and `DatabaseService` stays the sole owner of the connection lifecycle:
 * it connects at bootstrap, logs and carries on if it cannot, and
 * `/health/ready` keeps traffic away until it can. `forFeature` is unaffected —
 * TypeORM builds a `Repository` lazily and only resolves entity metadata at
 * query time.
 *
 * `TypeOrmCoreModule` is itself `@Global()`, so `DataSource` and `EntityManager`
 * are injectable everywhere, exactly as before.
 */

import { Global, Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { EnvService } from '../../env/env.service.js';
import { readCaCertificate } from './ca-certificate.js';
import { dataSourceOptionsFrom } from './data-source.options.js';
import { DatabaseHealthIndicator } from './database.health.js';
import { DatabaseService } from './database.service.js';

@Global()
@Module({
  imports: [
    TerminusModule,
    TypeOrmModule.forRootAsync({
      inject: [EnvService],
      useFactory: (env: EnvService) => ({
        ...dataSourceOptionsFrom(
          {
            DATABASE_URL: env.get('DATABASE_URL'),
            DATABASE_POOL_MAX: env.get('DATABASE_POOL_MAX'),
            DATABASE_POOL_MIN: env.get('DATABASE_POOL_MIN'),
            DATABASE_POOL_IDLE_TIMEOUT_MS: env.get('DATABASE_POOL_IDLE_TIMEOUT_MS'),
            OTEL_SERVICE_NAME: env.get('OTEL_SERVICE_NAME'),
          },
          { caCertificate: readCaCertificate(env.optional('DATABASE_SSL_CA_PATH')) },
        ),
        // See the header: `DatabaseService` connects, not the module.
        manualInitialization: true,
      }),
      // Explicit rather than relying on the default, so the DataSource this
      // application uses is unambiguously the one built from our own options.
      // `options` is typed optional by `TypeOrmDataSourceFactory` but is always
      // passed by `createDataSourceFactory`; throwing beats asserting, because
      // an absent options object would otherwise become a DataSource with no
      // driver and a confusing error several layers later.
      dataSourceFactory: async (options) => {
        if (options === undefined) throw new Error('TypeORM data source options are missing');
        return new DataSource(options);
      },
    }),
  ],
  providers: [DatabaseService, DatabaseHealthIndicator],
  exports: [TypeOrmModule, DatabaseService, DatabaseHealthIndicator],
})
export class DatabaseModule {}
