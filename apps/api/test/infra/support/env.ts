/**
 * An `EnvService` over a literal environment, for unit-testing infra services.
 *
 * The services under test only read keys; wiring a Nest container and a real
 * `ConfigService` to hand them a string would test `@nestjs/config`, which
 * already has its own tests. The defaults below mirror `.env.example`, so a
 * test overrides only the key it is about.
 */

import type { ApiEnv } from '@jeiger/config';

import { EnvService } from '../../../src/env/env.service.js';

const DEFAULTS = {
  NODE_ENV: 'test',
  PORT: 3001,
  LOG_LEVEL: 'fatal',
  CORS_ALLOWED_ORIGINS: ['http://localhost:3000'],
  OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
  OTEL_SERVICE_NAME: 'jeiger-api-test',

  DATABASE_URL: 'postgresql://jeiger_api:pw@127.0.0.1:5432/jeiger',
  DATABASE_POOL_MAX: 5,

  CASSANDRA_CONTACT_POINTS: ['127.0.0.1'],
  CASSANDRA_PORT: 9042,
  CASSANDRA_LOCAL_DATACENTER: 'local-dc1',
  CASSANDRA_USERNAME: 'jeiger_api',
  CASSANDRA_PASSWORD: 'pw',
  CASSANDRA_KEYSPACE_CORE: 'jeiger_core',
  CASSANDRA_KEYSPACE_SOCIAL: 'jeiger_social',
  CASSANDRA_KEYSPACE_GAME: 'jeiger_game',
  CASSANDRA_KEYSPACE_ANALYTICS: 'jeiger_analytics',

  REDIS_URL: 'redis://127.0.0.1:6379',

  OPENSEARCH_URL: 'http://127.0.0.1:9200',
  OPENSEARCH_USERNAME: 'admin',
  OPENSEARCH_PASSWORD: 'pw',
  OPENSEARCH_TLS_REJECT_UNAUTHORIZED: true,
  OPENSEARCH_INDEX_PREFIX: 'jeiger_test',

  S3_ENDPOINT: 'http://127.0.0.1:9000',
  S3_REGION: 'us-east-1',
  S3_ACCESS_KEY_ID: 'jeiger_app',
  S3_SECRET_ACCESS_KEY: 'pw',
  S3_BUCKET_PRIVATE: 'media-private',
  S3_BUCKET_PUBLIC: 'media-public',
  S3_FORCE_PATH_STYLE: true,
  CDN_BASE_URL: 'http://127.0.0.1:9000/media-public/',
} as const satisfies Partial<ApiEnv>;

/** @param overrides keys this test cares about, on top of the defaults. */
export function fakeEnv(overrides: Partial<ApiEnv> = {}): EnvService {
  const values = { ...DEFAULTS, ...overrides } as Partial<ApiEnv>;

  return {
    get: (key: keyof ApiEnv) => values[key],
    optional: (key: keyof ApiEnv) => values[key],
    isProduction: values.NODE_ENV === 'production',
  } as unknown as EnvService;
}
