/**
 * Points `apiEnvSchema` at the Testcontainers stores before any test boots the app.
 *
 * `.env.example` is loaded first, exactly as the unit suite does, so every key
 * the schema requires is present and the file stays validated on every run. The
 * store keys are then overwritten with the container's addresses.
 *
 * Two of the example's values are deliberately *removed* rather than replaced:
 *
 *  - `DATABASE_SSL_CA_PATH` — the container's Postgres speaks plaintext, and
 *    handing TypeORM a CA would make it demand a TLS handshake that cannot
 *    happen.
 *  - `OPENSEARCH_TLS_REJECT_UNAUTHORIZED` is set to `true`: the harness runs
 *    OpenSearch with security off, so there is no self-signed certificate to
 *    forgive and no reason to leave verification disabled in a test.
 *
 * The identity key paths are replaced with a freshly generated set, as in the
 * unit suite: a clean checkout has no `.keys/` directory and P10 made key
 * material a boot-time dependency.
 */

import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { inject } from 'vitest';

import { useTestKeys } from '../support/keys.setup.js';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const exampleEnvPath = resolve(packageRoot, '.env.example');

if (!existsSync(exampleEnvPath)) {
  throw new Error(
    `Expected ${exampleEnvPath} to exist; the API env contract is validated against it.`,
  );
}

process.loadEnvFile(exampleEnvPath);

const stores = inject('stores');

process.env['NODE_ENV'] = 'test';
// A fresh Ed25519 pair and PII master key per run, in the OS temp directory —
// never committed. See `test/support/keys.setup.ts`.
useTestKeys();
// Every request would otherwise print a full req/res object and bury the
// assertions; `fatal` keeps the logger wired without emitting on a passing run.
process.env['LOG_LEVEL'] = 'fatal';

process.env['DATABASE_URL'] = stores.postgres.url;
delete process.env['DATABASE_SSL_CA_PATH'];

process.env['REDIS_URL'] = stores.redis.url;

process.env['CASSANDRA_CONTACT_POINTS'] = stores.cassandra.contactPoints;
process.env['CASSANDRA_PORT'] = String(stores.cassandra.port);
process.env['CASSANDRA_LOCAL_DATACENTER'] = stores.cassandra.localDatacenter;
process.env['CASSANDRA_USERNAME'] = stores.cassandra.username;
process.env['CASSANDRA_PASSWORD'] = stores.cassandra.password;
process.env['CASSANDRA_KEYSPACE_CORE'] = stores.cassandra.keyspaces.core;
process.env['CASSANDRA_KEYSPACE_SOCIAL'] = stores.cassandra.keyspaces.social;
process.env['CASSANDRA_KEYSPACE_GAME'] = stores.cassandra.keyspaces.game;
process.env['CASSANDRA_KEYSPACE_ANALYTICS'] = stores.cassandra.keyspaces.analytics;

process.env['OPENSEARCH_URL'] = stores.opensearch.url;
process.env['OPENSEARCH_USERNAME'] = stores.opensearch.username;
process.env['OPENSEARCH_PASSWORD'] = stores.opensearch.password;
process.env['OPENSEARCH_TLS_REJECT_UNAUTHORIZED'] = 'true';
// A prefix per worker, so two test files indexing at the same time cannot see
// each other's documents.
process.env['OPENSEARCH_INDEX_PREFIX'] = `jeiger_test_${process.pid}`;

// Mailpit stands in for the SMTP relay. `EMAIL_PROVIDER=smtp` is already what
// `.env.example` says, and the two SaaS keys stay unset — which is exactly the
// state `EmailProviderRegistry` falls back on, so the suite exercises the same
// resolution a developer's machine does.
process.env['SMTP_URL'] = stores.mailpit.smtpUrl;
process.env['MAILPIT_API_URL'] = stores.mailpit.apiUrl;
delete process.env['SENDGRID_API_KEY'];
delete process.env['BREVO_API_KEY'];

// MinIO stands in for the S3-compatible object store (ADR-005). P12's erasure
// deletes by prefix in *both* buckets, and only a real bucket can prove the
// objects are gone — a fake would prove `deletePrefix` was called.
process.env['S3_ENDPOINT'] = stores.minio.endpoint;
process.env['S3_REGION'] = stores.minio.region;
process.env['S3_ACCESS_KEY_ID'] = stores.minio.accessKeyId;
process.env['S3_SECRET_ACCESS_KEY'] = stores.minio.secretAccessKey;
process.env['S3_BUCKET_PRIVATE'] = stores.minio.privateBucket;
process.env['S3_BUCKET_PUBLIC'] = stores.minio.publicBucket;
// MinIO addresses buckets by path, as `infra/local` does.
process.env['S3_FORCE_PATH_STYLE'] = 'true';
