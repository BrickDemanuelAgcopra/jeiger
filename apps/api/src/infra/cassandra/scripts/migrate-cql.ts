/* oxlint-disable no-await-in-loop -- keyspaces are migrated one at a time on purpose:
   concurrent DDL on a Cassandra cluster causes schema disagreement. */
/**
 * `pnpm --filter api db:migrate:cql` — apply the Cassandra schema (ADR-002).
 *
 * The relational side has `db:migrate`; this is its counterpart, and it is a
 * separate command rather than a step inside that one because the two target
 * different clusters, fail for different reasons and are run at different points
 * of a deploy (PDD §16 runs both as pre-deploy jobs).
 *
 * It carries the same refusal `db:migrate` does — CLAUDE.md: "Never run
 * e2e/migrations against non-local DBs" — reusing `isLocalDatabaseHost` so the
 * two commands cannot disagree about what "local" means. The escape hatch is
 * the same `ALLOW_REMOTE_MIGRATIONS=true`.
 *
 * There is deliberately **no revert**: `CqlMigrationRunner` has none, because
 * dropping a Cassandra column destroys its data irrecoverably and "undo the last
 * migration" is not an operation worth making one command away.
 */

import { apiEnvSchema, parseEnv } from '@jeiger/config';
import { Client } from 'cassandra-driver';

import { cqlMigrationsFor, keyspacesWithCqlMigrations } from '../../../migrations/cql/index.js';
import { assertValidKeyspaceName } from '../cassandra.service.js';
import { CASSANDRA_KEYSPACE_ENV_KEYS } from '../cassandra.constants.js';
import { CqlMigrationRunner } from '../cql-migration.runner.js';
import { assertCqlTargetAllowed } from './cql-migration-target.guard.js';

async function main(): Promise<void> {
  const env = parseEnv(apiEnvSchema);
  assertCqlTargetAllowed(env.CASSANDRA_CONTACT_POINTS, env.ALLOW_REMOTE_MIGRATIONS ?? false);

  const keyspaces = keyspacesWithCqlMigrations();
  if (keyspaces.length === 0) {
    console.log('db:migrate:cql: no CQL migrations are registered.');
    return;
  }

  for (const keyspace of keyspaces) {
    const name = assertValidKeyspaceName(env[CASSANDRA_KEYSPACE_ENV_KEYS[keyspace]]);
    const client = new Client({
      contactPoints: [...env.CASSANDRA_CONTACT_POINTS],
      localDataCenter: env.CASSANDRA_LOCAL_DATACENTER,
      keyspace: name,
      credentials: {
        username: env.CASSANDRA_USERNAME,
        password: env.CASSANDRA_PASSWORD,
      },
      protocolOptions: { port: env.CASSANDRA_PORT },
    });

    try {
      await client.connect();
      const applied = await new CqlMigrationRunner(client).run(name, cqlMigrationsFor(keyspace));
      console.log(
        applied.length === 0
          ? `db:migrate:cql: ${name} is up to date.`
          : `db:migrate:cql: ${name} applied ${applied.join(', ')}.`,
      );
    } finally {
      await client.shutdown();
    }
  }
}

try {
  await main();
} catch (error) {
  console.error(`db:migrate:cql failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
