/**
 * Builds the `DataSource` the CLI scripts use, outside the Nest container.
 *
 * `db:migrate` must not boot the application: starting Nest would open Redis,
 * Cassandra and OpenSearch connections, register a queue worker and bind an
 * HTTP port, none of which a migration needs and all of which can fail for
 * reasons unrelated to the schema.
 *
 * The environment is validated with the same `apiEnvSchema` the app boots
 * against, so a migration run cannot succeed against a configuration the API
 * would reject.
 */

import { apiEnvSchema } from '@jeiger/config';
import { DataSource } from 'typeorm';

import { readCaCertificate } from '../ca-certificate.js';
import { dataSourceOptionsFrom, type DataSourceOverrides } from '../data-source.options.js';
import { assertMigrationTargetAllowed } from '../migration-target.guard.js';

/**
 * @throws when the environment is invalid, or when the target is a remote
 * database and `ALLOW_REMOTE_MIGRATIONS` is not set (see the guard).
 */
export function createStandaloneDataSource(
  environment: NodeJS.ProcessEnv = process.env,
  overrides: DataSourceOverrides = {},
): DataSource {
  const env = apiEnvSchema.parse(environment);

  assertMigrationTargetAllowed(env.DATABASE_URL, env.ALLOW_REMOTE_MIGRATIONS ?? false);

  return new DataSource(
    dataSourceOptionsFrom(env, {
      caCertificate: readCaCertificate(env.DATABASE_SSL_CA_PATH),
      ...overrides,
    }),
  );
}
