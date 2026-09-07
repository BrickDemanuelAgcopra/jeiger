/* oxlint-disable no-await-in-loop -- keyspaces are created one at a time: concurrent
   DDL on a single Cassandra node causes schema disagreement. */
/**
 * The Testcontainers harness: real PostgreSQL + PostGIS, Redis, Cassandra and
 * OpenSearch for the integration suite (PDD §18).
 *
 * Real stores rather than mocks, because what the integration tests exist to
 * prove cannot be mocked: that a TypeORM migration actually round-trips, that a
 * Redis consumer group actually redelivers an unacknowledged entry, that a
 * `SET NX` actually loses the race it is supposed to lose.
 *
 * Images are pinned by digest and are the *same* digests as
 * `infra/local/docker-compose.yml`, so a developer who has run `pnpm infra:up`
 * has already pulled them and the suite tests the versions the app runs
 * against. `test/infra/container-images.test.ts` asserts the two lists match,
 * so bumping one and forgetting the other is a failing test rather than a
 * subtle version skew.
 */

import { CassandraContainer, type StartedCassandraContainer } from '@testcontainers/cassandra';
import { OpenSearchContainer, type StartedOpenSearchContainer } from '@testcontainers/opensearch';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Client } from 'cassandra-driver';

/** Kept in step with `infra/local/docker-compose.yml` (see the test named above). */
export const CONTAINER_IMAGES = {
  postgres:
    'postgis/postgis:16-3.5@sha256:94146ac37bc61e2322f88016056c5920729cb8c64c8542ed590af8fc2abdac07',
  cassandra:
    'cassandra:5.0.9@sha256:d35e159439b302146f964919904f84fd3c2cebf347272b8cb8c4368c1cf200e5',
  redis: 'redis:8.10.1@sha256:298e5b3bc566bade82f46ad5511777a4a07a294097ce16ada2f6a42be5239df5',
  opensearch:
    'opensearchproject/opensearch:3.8.0@sha256:bcc1797519726ceb6d651d4a3e60b7c30da91793914a8dfe75fd441d4f641509',
} as const;

/** The four keyspaces `CassandraService` opens a client for (ADR-002). */
export const TEST_KEYSPACES = {
  core: 'jeiger_core',
  social: 'jeiger_social',
  game: 'jeiger_game',
  analytics: 'jeiger_analytics',
} as const;

/** Everything an integration test needs to point the app at the containers. */
export interface StoreConnections {
  readonly postgres: { readonly url: string };
  readonly redis: { readonly url: string };
  readonly cassandra: {
    readonly contactPoints: string;
    readonly port: number;
    readonly localDatacenter: string;
    readonly username: string;
    readonly password: string;
    readonly keyspaces: typeof TEST_KEYSPACES;
  };
  readonly opensearch: {
    readonly url: string;
    readonly username: string;
    readonly password: string;
  };
}

export interface StartedStores {
  readonly connections: StoreConnections;
  stop(): Promise<void>;
}

/**
 * Cassandra containers take the longest to become healthy — gossip settling
 * plus the schema agreement wait — so the four start concurrently rather than
 * in sequence. The wall-clock difference is minutes, not seconds.
 */
export async function startStores(): Promise<StartedStores> {
  const [postgres, redis, cassandra, opensearch] = await Promise.all([
    new PostgreSqlContainer(CONTAINER_IMAGES.postgres)
      .withDatabase('jeiger_test')
      .withUsername('jeiger_test')
      .withPassword('jeiger_test')
      .start(),
    new RedisContainer(CONTAINER_IMAGES.redis).start(),
    new CassandraContainer(CONTAINER_IMAGES.cassandra).withDatacenter('dc1').start(),
    // Security off: the plugin's demo certificates and its zxcvbn password rule
    // are worth exercising in `infra/local`, but here they would only make the
    // suite slower and its failures harder to read.
    new OpenSearchContainer(CONTAINER_IMAGES.opensearch).withSecurityEnabled(false).start(),
  ]);

  await createKeyspaces(cassandra);

  const connections: StoreConnections = {
    postgres: { url: postgres.getConnectionUri() },
    redis: { url: redis.getConnectionUrl() },
    cassandra: {
      contactPoints: cassandra.getHost(),
      port: cassandra.getPort(),
      localDatacenter: cassandra.getDatacenter(),
      username: cassandra.getUsername(),
      password: cassandra.getPassword(),
      keyspaces: TEST_KEYSPACES,
    },
    opensearch: {
      url: opensearch.getHttpUrl(),
      username: opensearch.getUsername(),
      password: opensearch.getPassword(),
    },
  };

  return {
    connections,
    async stop(): Promise<void> {
      await Promise.allSettled([
        postgres.stop(),
        redis.stop(),
        cassandra.stop(),
        opensearch.stop(),
      ]);
    },
  };
}

/**
 * Creates the four keyspaces.
 *
 * `CassandraService` opens each client *with* a keyspace, so connecting to one
 * that does not exist fails at boot — which in `infra/local` is handled by
 * `init/cassandra/01-roles-keyspaces.cql`. This is that file's equivalent, kept
 * minimal: `SimpleStrategy` with RF 1 is right for a single-node container and
 * wrong for anything else, which is why it lives in the test harness and not in
 * application code.
 */
async function createKeyspaces(cassandra: StartedCassandraContainer): Promise<void> {
  const client = new Client({
    contactPoints: [cassandra.getHost()],
    localDataCenter: cassandra.getDatacenter(),
    protocolOptions: { port: cassandra.getPort() },
    credentials: {
      username: cassandra.getUsername(),
      password: cassandra.getPassword(),
    },
  });

  try {
    await client.connect();
    for (const keyspace of Object.values(TEST_KEYSPACES)) {
      await client.execute(
        `CREATE KEYSPACE IF NOT EXISTS ${keyspace} ` +
          "WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}",
      );
    }
  } finally {
    await client.shutdown();
  }
}

export type {
  StartedCassandraContainer,
  StartedOpenSearchContainer,
  StartedPostgreSqlContainer,
  StartedRedisContainer,
};
