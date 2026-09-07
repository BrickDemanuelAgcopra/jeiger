/**
 * PostgreSQL + PostGIS — the transactional truth (PDD §5.1, ADR-001).
 *
 * `@nestjs/typeorm` is deliberately **not** installed yet. There are no
 * entities until P07, so all it would add today is a package nothing imports
 * and a `forRootAsync` that awaits `initialize()` and therefore fails boot when
 * the database is down — the opposite of what `DatabaseService` is for. When
 * the first entity lands, that prompt can layer `TypeOrmModule.forRootAsync`
 * over this same `DataSource` through its `dataSourceFactory` option.
 *
 * Global, because every module from P07 onward takes a repository from it.
 */

import { Global, Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { DataSource } from 'typeorm';

import { EnvService } from '../../env/env.service.js';
import { readCaCertificate } from './ca-certificate.js';
import { dataSourceOptionsFrom } from './data-source.options.js';
import { DatabaseHealthIndicator } from './database.health.js';
import { DatabaseService } from './database.service.js';

@Global()
@Module({
  imports: [TerminusModule],
  providers: [
    {
      provide: DataSource,
      inject: [EnvService],
      useFactory: (env: EnvService): DataSource =>
        new DataSource(
          dataSourceOptionsFrom(
            {
              DATABASE_URL: env.get('DATABASE_URL'),
              DATABASE_POOL_MAX: env.get('DATABASE_POOL_MAX'),
              OTEL_SERVICE_NAME: env.get('OTEL_SERVICE_NAME'),
            },
            { caCertificate: readCaCertificate(env.optional('DATABASE_SSL_CA_PATH')) },
          ),
        ),
    },
    DatabaseService,
    DatabaseHealthIndicator,
  ],
  exports: [DataSource, DatabaseService, DatabaseHealthIndicator],
})
export class DatabaseModule {}
