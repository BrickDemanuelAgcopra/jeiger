/* oxlint-disable no-await-in-loop -- keyspaces are created one at a time: concurrent
   DDL on a single Cassandra node causes schema disagreement. */
/**
 * The Testcontainers harness: real PostgreSQL + PostGIS, Redis, Cassandra,
 * OpenSearch, Mailpit and MinIO for the integration suite (PDD §18).
 *
 * Real stores rather than mocks, because what the integration tests exist to
 * prove cannot be mocked: that a TypeORM migration actually round-trips, that a
 * Redis consumer group actually redelivers an unacknowledged entry, that a
 * `SET NX` actually loses the race it is supposed to lose — and, from P09,
 * that an email sent through the PDD §12 pipeline actually arrives in an
 * inbox.
 *
 * Images are pinned by digest and are the *same* digests as
 * `infra/local/docker-compose.yml`, so a developer who has run `pnpm infra:up`
 * has already pulled them and the suite tests the versions the app runs
 * against. `test/infra/container-images.test.ts` asserts the two lists match,
 * so bumping one and forgetting the other is a failing test rather than a
 * subtle version skew.
 */

import { CassandraContainer, type StartedCassandraContainer } from '@testcontainers/cassandra';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { OpenSearchContainer, type StartedOpenSearchContainer } from '@testcontainers/opensearch';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Client } from 'cassandra-driver';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';

/** Kept in step with `infra/local/docker-compose.yml` (see the test named above). */
export const CONTAINER_IMAGES = {
  postgres:
    'postgis/postgis:16-3.5@sha256:94146ac37bc61e2322f88016056c5920729cb8c64c8542ed590af8fc2abdac07',
  cassandra:
    'cassandra:5.0.9@sha256:d35e159439b302146f964919904f84fd3c2cebf347272b8cb8c4368c1cf200e5',
  redis: 'redis:8.10.1@sha256:298e5b3bc566bade82f46ad5511777a4a07a294097ce16ada2f6a42be5239df5',
  opensearch:
    'opensearchproject/opensearch:3.8.0@sha256:bcc1797519726ceb6d651d4a3e60b7c30da91793914a8dfe75fd441d4f641509',
  // P09's acceptance criterion is an email that actually arrives, and the only
  // way to assert that is a real SMTP server with a queryable inbox.
  mailpit:
    'axllent/mailpit:v1.31.1@sha256:98b916bd3c8d61f7633a52d3ea2f58d00620cb01ca57ab59edde68c347a95365',
  // P12's is an erasure that removes rows in *every* store (PDD §15), and
  // object storage is the fourth of them. A fake would prove that
  // `deletePrefix` was called; only a real bucket proves the objects are gone.
  // Chainguard's rebuild, NOT MinIO's own images: `minio/minio` is gone from
  // Docker Hub and quay.io now answers 401, so the first GitHub CI run could not
  // pull it (TASK-108f, PRD §12 q1208). Same server; the entrypoint is the
  // binary, so `server /data` below is unchanged. `container-images.test.ts`
  // asserts this and infra/local/docker-compose.yml still agree.
  minio:
    'cgr.dev/chainguard/minio:latest-dev@sha256:74ef50b64473eddd005d5c9ac89240f01b5d92adf231635d04c7d0c36675a0e7',
  // The `mc` the data plane's provision job and infra/local's minio-init run.
  // Only the bucket-visibility suite starts it, to provision a user the way
  // staging's is provisioned (TASK-108m).
  minioClient:
    'cgr.dev/chainguard/minio-client:latest-dev@sha256:b32dc636c2b3cc2a4c15fd8f690d5826a255ace61e18a7652296b158895169ca',
} as const;

/** The four keyspaces `CassandraService` opens a client for (ADR-002). */
export const TEST_KEYSPACES = {
  core: 'jeiger_core',
  social: 'jeiger_social',
  game: 'jeiger_game',
  analytics: 'jeiger_analytics',
} as const;

/** The credentials the MinIO container starts with. Local-only, by definition. */
export const TEST_S3 = {
  accessKeyId: 'jeiger_test',
  secretAccessKey: 'jeiger_test_secret',
  region: 'us-east-1',
  privateBucket: 'jeiger-test-private',
  publicBucket: 'jeiger-test-public',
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
  readonly mailpit: {
    /** `smtp://…`, for `SMTP_URL`. */
    readonly smtpUrl: string;
    /** The HTTP API root, which is how a test reads what was delivered. */
    readonly apiUrl: string;
  };
  readonly minio: {
    /** `http://…`, for `S3_ENDPOINT`. */
    readonly endpoint: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly region: string;
    readonly privateBucket: string;
    readonly publicBucket: string;
  };
}

export interface StartedStores {
  readonly connections: StoreConnections;
  stop(): Promise<void>;
}

/**
 * Cassandra containers take the longest to become healthy — gossip settling
 * plus the schema agreement wait — so the five start concurrently rather than
 * in sequence. The wall-clock difference is minutes, not seconds.
 */
/** The JVM stores' startup ceiling; their modules default to 120 s (TASK-108f). */
const STORE_STARTUP_TIMEOUT_MS = 300_000;

export async function startStores(): Promise<StartedStores> {
  const [postgres, redis, cassandra, opensearch, mailpit, minio] = await Promise.all([
    new PostgreSqlContainer(CONTAINER_IMAGES.postgres)
      .withDatabase('jeiger_test')
      .withUsername('jeiger_test')
      .withPassword('jeiger_test')
      .start(),
    new RedisContainer(CONTAINER_IMAGES.redis).start(),
    // Five minutes, not the module's 120 s: on a hosted CI runner (2-4 vCPU,
    // every store booting at once) Cassandra's health check missed 120 s in two
    // of four shards (TASK-108f). Locally it is healthy in about a minute, and
    // a longer ceiling costs nothing when the store is quicker.
    // The heap is pinned, as `infra/local/docker-compose.yml` pins it: without it
    // `cassandra-env.sh` sizes the heap from the memory it can see, which is the
    // whole machine — 8 GB on the 48 GB CI box (TASK-148), where the JVM reached
    // ~9.6 GB resident and the instance's 10 GiB cap OOM-killed it.
    // The module's own health check is this cqlsh query every 250 ms with a
    // 1 s timeout. cqlsh is a Python start-up: 1.0-1.7 s on the CI box even
    // idle (TASK-148), so every probe timed out and Cassandra, up and serving,
    // was never "healthy" — all four shards failed at the 300 s ceiling. Same
    // query, a timeout it can meet; `cassandra`/`cassandra` are the module's
    // default credentials, which this harness keeps.
    new CassandraContainer(CONTAINER_IMAGES.cassandra)
      .withDatacenter('dc1')
      .withEnvironment({ MAX_HEAP_SIZE: '1G', HEAP_NEWSIZE: '256M' })
      .withHealthCheck({
        test: [
          'CMD-SHELL',
          'cqlsh -u cassandra -p cassandra -e "SELECT release_version FROM system.local;"',
        ],
        interval: 2_000,
        timeout: 10_000,
        retries: 150,
      })
      .withStartupTimeout(STORE_STARTUP_TIMEOUT_MS)
      .start(),
    // Security off: the plugin's demo certificates and its zxcvbn password rule
    // are worth exercising in `infra/local`, but here they would only make the
    // suite slower and its failures harder to read.
    new OpenSearchContainer(CONTAINER_IMAGES.opensearch)
      .withSecurityEnabled(false)
      // A throwaway node: its disk watermarks protect a cluster from filling a
      // real disk, and on a hosted CI runner — mostly full of images — the
      // flood stage blocked every index creation (`cluster create-index
      // blocked`, four search suites, TASK-108f). Nothing here outlives the run.
      .withEnvironment({ 'cluster.routing.allocation.disk.threshold_enabled': 'false' })
      // Pinned like `infra/local`'s, for the reason Cassandra's is above.
      .withEnvironment({ OPENSEARCH_JAVA_OPTS: '-Xms512m -Xmx512m' })
      .withStartupTimeout(STORE_STARTUP_TIMEOUT_MS)
      .start(),
    // `MP_SMTP_AUTH_ACCEPT_ANY` so the path the suite exercises is the
    // *authenticated* one, exactly as `infra/local/docker-compose.yml` does —
    // an integration test that only proved anonymous submission works would
    // not prove the credentials in `SMTP_URL` are used.
    new GenericContainer(CONTAINER_IMAGES.mailpit)
      .withEnvironment({ MP_SMTP_AUTH_ACCEPT_ANY: '1', MP_SMTP_AUTH_ALLOW_INSECURE: '1' })
      .withExposedPorts(1025, 8025)
      .withWaitStrategy(Wait.forHttp('/readyz', 8025))
      .start(),
    // `server /data` is MinIO's own entrypoint argument; the console port is
    // deliberately not exposed, because nothing here drives a browser.
    new GenericContainer(CONTAINER_IMAGES.minio)
      .withEnvironment({
        MINIO_ROOT_USER: TEST_S3.accessKeyId,
        MINIO_ROOT_PASSWORD: TEST_S3.secretAccessKey,
      })
      .withCommand(['server', '/data'])
      .withExposedPorts(9000)
      .withWaitStrategy(Wait.forHttp('/minio/health/live', 9000))
      .start(),
  ]);

  await createKeyspaces(cassandra);
  await createBuckets(`http://${minio.getHost()}:${String(minio.getMappedPort(9000))}`);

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
    mailpit: {
      smtpUrl: `smtp://jeiger:local@${mailpit.getHost()}:${String(mailpit.getMappedPort(1025))}`,
      apiUrl: `http://${mailpit.getHost()}:${String(mailpit.getMappedPort(8025))}`,
    },
    minio: {
      endpoint: `http://${minio.getHost()}:${String(minio.getMappedPort(9000))}`,
      ...TEST_S3,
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
        mailpit.stop(),
        minio.stop(),
      ]);
    },
  };
}

/**
 * Creates the two buckets.
 *
 * `infra/local` does this with `mc` in a second container; here it is two SDK
 * calls, which avoids pulling a second image for two `PUT`s. `BucketAlreadyOwnedByYou`
 * is tolerated so a re-run against a reused container is a no-op rather than a
 * failure — the same posture every seeder in this repository takes.
 */
async function createBuckets(endpoint: string): Promise<void> {
  const client = new S3Client({
    endpoint,
    region: TEST_S3.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: TEST_S3.accessKeyId,
      secretAccessKey: TEST_S3.secretAccessKey,
    },
  });

  try {
    for (const bucket of [TEST_S3.privateBucket, TEST_S3.publicBucket]) {
      await client.send(new CreateBucketCommand({ Bucket: bucket })).catch((error: unknown) => {
        const name = (error as { name?: string }).name;
        if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw error;
      });
    }
  } finally {
    client.destroy();
  }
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
  StartedTestContainer,
};
