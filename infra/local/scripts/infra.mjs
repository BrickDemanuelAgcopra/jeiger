#!/usr/bin/env node
/**
 * JEIGER local infrastructure driver — `pnpm infra:up | infra:down | infra:reset`.
 *
 * Node rather than a shell script because the same command has to work from
 * PowerShell, Git Bash and a Linux shell.
 *
 * Everything it does beyond `docker compose` is bootstrap that compose cannot
 * express by itself:
 *   · copy infra/local/.env.example to .env on first run
 *   · mint the PostgreSQL TLS material (openssl runs inside the postgres
 *     image, so no host toolchain is assumed)
 *   · run the two one-shot init containers, which sit behind the `init`
 *     compose profile so a bare `docker compose up` cannot half-apply them
 *   · verify the TASK-002 acceptance criteria: every store reachable as a
 *     non-superuser role, and unauthenticated or plaintext access refused
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const localDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const composeFile = join(localDir, 'docker-compose.yml');
const envFile = join(localDir, '.env');
const envExample = join(localDir, '.env.example');
const certsDir = join(localDir, 'certs');

/** Long-running services; the `init` profile is deliberately not in this list. */
const CORE_SERVICES = [
  'postgres',
  'cassandra',
  'redis',
  'opensearch',
  'minio',
  'mailpit',
  'otel-collector',
  'jaeger',
];

/**
 * Read an image pin straight out of the compose file so the openssl helper
 * below can never drift from the image the database itself runs.
 *
 * @param {string} repository
 * @returns {string}
 */
function readImagePin(repository) {
  const contents = readFileSync(composeFile, 'utf8');
  const match = contents.match(new RegExp(`^\\s*image:\\s*(${repository}:\\S+)$`, 'm'));
  if (!match?.[1]) throw new Error(`no pinned image for ${repository} in ${composeFile}`);
  return match[1];
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ capture?: boolean; allowFailure?: boolean }} [options]
 */
function run(command, args, options = {}) {
  const { capture = false, allowFailure = false } = options;
  const result = spawnSync(command, args, {
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    if (capture) {
      process.stderr.write(result.stdout ?? '');
      process.stderr.write(result.stderr ?? '');
    }
    process.exit(result.status ?? 1);
  }
  return result;
}

/**
 * @param {string[]} args
 * @param {{ capture?: boolean; allowFailure?: boolean }} [options]
 */
function compose(args, options) {
  return run('docker', ['compose', '--file', composeFile, '--env-file', envFile, ...args], options);
}

/** @param {string} text */
function heading(text) {
  console.log(`\n== ${text}`);
}

function requireDocker() {
  const probe = run('docker', ['info', '--format', '{{.ServerVersion}}'], {
    capture: true,
    allowFailure: true,
  });
  if (probe.status !== 0) {
    console.error('Docker is not reachable. Start Docker Desktop (or dockerd) and try again.');
    process.exit(1);
  }
}

function ensureEnvFile() {
  if (existsSync(envFile)) return;
  copyFileSync(envExample, envFile);
  console.log('infra: created infra/local/.env from .env.example (local-only credentials)');
}

/**
 * Mint a local CA and a PostgreSQL server certificate.
 *
 * The SANs cover both names the server is reached by — `postgres` from inside
 * the compose network, `localhost` from the host — so an application can use
 * sslmode=verify-full against infra/local/certs/ca.crt from either side.
 */
function ensureCertificates() {
  if (existsSync(join(certsDir, 'server.crt')) && existsSync(join(certsDir, 'server.key'))) return;
  mkdirSync(certsDir, { recursive: true });
  heading('Generating PostgreSQL TLS material (infra/local/certs, git-ignored)');

  const script = [
    'set -euo pipefail',
    'cd /out',
    // No `-addext basicConstraints`: `openssl req -x509` already emits
    // `basicConstraints=critical,CA:TRUE`, and adding a second copy produces a
    // certificate with two `basicConstraints` extensions. X.509 forbids that,
    // so OpenSSL and Node both reject the CA outright ("unable to verify the
    // first certificate") — which silently made `sslmode=verify-full`
    // impossible against infra/local, the very thing these certificates exist
    // for. `keyUsage` is added because `req -x509` does not supply one.
    'openssl req -x509 -newkey rsa:4096 -sha256 -days 825 -nodes -keyout ca.key -out ca.crt' +
      ' -subj "/CN=JEIGER local development CA"' +
      ' -addext "keyUsage=critical,keyCertSign,cRLSign"',
    'openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj "/CN=postgres"',
    'printf "subjectAltName=DNS:postgres,DNS:localhost,IP:127.0.0.1\\n' +
      'extendedKeyUsage=serverAuth\\n" > server.ext',
    'openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt' +
      ' -days 825 -sha256 -extfile server.ext',
    'rm -f server.csr server.ext ca.srl',
    'chmod 644 ca.crt server.crt',
  ].join('\n');

  run('docker', [
    'run',
    '--rm',
    '--entrypoint',
    'bash',
    '--volume',
    `${certsDir}:/out`,
    readImagePin('postgis/postgis'),
    '-c',
    script,
  ]);
}

/**
 * Pull every image `up` will start, three tries each, before anything starts.
 *
 * One registry hiccup ("connection reset by peer" fetching cgr.dev's token)
 * failed a whole CI job before any test ran (TASK-108h), and the sharded e2e
 * matrix runs this in eighteen jobs per pipeline. A pull that still fails after
 * the retries is left to `up`, which uses an image already present — so a
 * developer offline with a warm cache is not stopped here.
 */
function pullImages() {
  heading('Pulling the pinned images');
  const services = [...CORE_SERVICES, 'cassandra-init', 'minio-init'];
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (
      compose(['--profile', 'init', 'pull', '--quiet', '--policy', 'missing', ...services], {
        allowFailure: true,
      }).status === 0
    ) {
      return;
    }
    if (attempt < 3) {
      console.warn(`infra: pull failed (attempt ${String(attempt)} of 3); retrying in 15s`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15_000);
    }
  }
  console.warn('infra: could not pull every image; starting with what is present');
}

function up() {
  pullImages();
  ensureCertificates();

  heading('Starting the JEIGER local data plane');
  compose(['up', '--detach', '--wait', ...CORE_SERVICES]);

  heading('Bootstrapping Cassandra roles and keyspaces');
  compose(['--profile', 'init', 'run', '--rm', 'cassandra-init']);

  heading('Bootstrapping MinIO buckets and the scoped service account');
  compose(['--profile', 'init', 'run', '--rm', 'minio-init']);

  verify();
  printEndpoints();
}

function down() {
  heading('Stopping the JEIGER local data plane (volumes kept)');
  compose(['down', '--remove-orphans']);
}

function reset() {
  heading('Destroying the JEIGER local data plane, its volumes and its certificates');
  compose(['down', '--volumes', '--remove-orphans']);
  rmSync(certsDir, { recursive: true, force: true });
  up();
}

function logs() {
  compose(['logs', '--follow', '--tail', '100', ...process.argv.slice(3)]);
}

// ---------------------------------------------------------------------------
// Acceptance checks (TASK-002): every store answers a non-superuser role and
// refuses the connection shapes CLAUDE.md forbids.
// ---------------------------------------------------------------------------

/** @returns {(key: string) => string} */
function envReader() {
  /** @type {Map<string, string>} */
  const parsed = new Map();
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match?.[1]) parsed.set(match[1], match[2] ?? '');
  }
  return (key) => {
    const value = parsed.get(key);
    if (value === undefined) throw new Error(`${key} is missing from infra/local/.env`);
    return value;
  };
}

let failures = 0;

/**
 * @param {string} description what the check proves
 * @param {'pass' | 'fail'} expect whether the command is supposed to succeed
 * @param {string[]} args arguments to `docker`
 */
function check(description, expect, args) {
  const result = run('docker', args, { capture: true, allowFailure: true });
  const ok = expect === 'pass' ? result.status === 0 : result.status !== 0;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${description}`);
  if (!ok) {
    failures += 1;
    const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(0, 6);
    for (const line of detail) console.log(`         ${line}`);
  }
}

/**
 * A SQL assertion for psql: division by zero turns a false claim into a
 * non-zero exit status, and count(*) always yields exactly one row, so an
 * empty result cannot pass by accident.
 *
 * @param {string} from the FROM clause, including any WHERE
 */
function assertRow(from) {
  return `SELECT 1 / (CASE WHEN count(*) = 1 THEN 1 ELSE 0 END) FROM ${from}`;
}

/**
 * @param {string} container
 * @param {...string} command
 */
function exec(container, ...command) {
  return ['exec', container, ...command];
}

/**
 * A shell one-liner inside a container. Used where the check needs a pipe or
 * needs to drop an environment variable the container sets for itself.
 *
 * @param {string} container
 * @param {string} script
 */
function shell(container, script) {
  return ['exec', container, 'sh', '-c', script];
}

function verify() {
  const get = envReader();
  failures = 0;

  heading('PostgreSQL — TLS required, per-app roles, no superuser');
  const pgUrl = (role, password, sslmode) =>
    `postgresql://${role}:${password}@127.0.0.1:5432/${get('POSTGRES_DB')}?sslmode=${sslmode}`;

  for (const [role, key] of [
    ['jeiger_api', 'PG_API_PASSWORD'],
    ['jeiger_worker', 'PG_WORKER_PASSWORD'],
    ['jeiger_indexer', 'PG_INDEXER_PASSWORD'],
    ['jeiger_game', 'PG_GAME_PASSWORD'],
  ]) {
    check(
      `${role} connects over TLS and is not a superuser`,
      'pass',
      exec(
        'jeiger-local-postgres',
        'psql',
        pgUrl(role, get(key), 'require'),
        '--no-psqlrc',
        '--tuples-only',
        '--command',
        assertRow(
          'pg_roles r JOIN pg_stat_ssl s ON s.pid = pg_backend_pid() ' +
            'WHERE r.rolname = current_user AND NOT r.rolsuper AND s.ssl',
        ),
      ),
    );
  }
  check(
    'a plaintext TCP connection is rejected rather than downgraded',
    'fail',
    exec(
      'jeiger-local-postgres',
      'psql',
      pgUrl('jeiger_api', get('PG_API_PASSWORD'), 'disable'),
      '--no-psqlrc',
      '--command',
      'SELECT 1',
    ),
  );
  check(
    'postgis, pgcrypto and citext are installed',
    'pass',
    exec(
      'jeiger-local-postgres',
      'psql',
      pgUrl('jeiger_api', get('PG_API_PASSWORD'), 'require'),
      '--no-psqlrc',
      '--tuples-only',
      '--command',
      'SELECT 1 / (CASE WHEN count(*) = 3 THEN 1 ELSE 0 END) FROM pg_extension ' +
        "WHERE extname IN ('postgis', 'pgcrypto', 'citext')",
    ),
  );

  heading('Cassandra — PasswordAuthenticator, role-scoped keyspaces');
  const cql = (user, password, statement) =>
    exec('jeiger-local-cassandra', 'cqlsh', '-u', user, '-p', password, '-e', statement);
  const version = 'SELECT release_version FROM system.local;';

  for (const [role, key] of [
    ['jeiger_api', 'CASSANDRA_API_PASSWORD'],
    ['jeiger_worker', 'CASSANDRA_WORKER_PASSWORD'],
    ['jeiger_indexer', 'CASSANDRA_INDEXER_PASSWORD'],
    ['jeiger_game', 'CASSANDRA_GAME_PASSWORD'],
  ]) {
    check(`${role} authenticates`, 'pass', cql(role, get(key), version));
  }
  check(
    'an unauthenticated CQL connection is refused',
    'fail',
    exec('jeiger-local-cassandra', 'cqlsh', '-e', version),
  );
  check(
    'the published cassandra/cassandra superuser password no longer works',
    'fail',
    cql('cassandra', 'cassandra', version),
  );
  check(
    'the four keyspaces exist',
    'pass',
    shell(
      'jeiger-local-cassandra',
      `cqlsh -u jeiger_api -p '${get('CASSANDRA_API_PASSWORD')}' ` +
        `-e "DESCRIBE KEYSPACES;" | tr ' ' '\\n' | grep -c '^jeiger_' | grep -qx 4`,
    ),
  );

  heading('Redis — requirepass, protected-mode');
  check(
    'redis-cli authenticates with the configured password',
    'pass',
    shell('jeiger-local-redis', `redis-cli -a '${get('REDIS_PASSWORD')}' --no-auth-warning PING`),
  );
  check(
    'an unauthenticated command is answered with NOAUTH',
    'pass',
    // REDISCLI_AUTH is set on the container for the healthcheck; drop it here
    // or the "unauthenticated" client would quietly authenticate itself.
    shell('jeiger-local-redis', 'unset REDISCLI_AUTH; redis-cli PING 2>&1 | grep -q NOAUTH'),
  );
  check(
    'protected-mode is on',
    'pass',
    shell(
      'jeiger-local-redis',
      `redis-cli -a '${get('REDIS_PASSWORD')}' --no-auth-warning CONFIG GET protected-mode` +
        ' | grep -qx yes',
    ),
  );

  heading('OpenSearch — security plugin on');
  check(
    'the cluster answers over TLS with credentials',
    'pass',
    shell(
      'jeiger-local-opensearch',
      `curl -sfk -u "admin:${get('OPENSEARCH_ADMIN_PASSWORD')}" https://localhost:9200/_cluster/health`,
    ),
  );
  check(
    'an anonymous request is refused',
    'fail',
    shell('jeiger-local-opensearch', 'curl -sfk https://localhost:9200/_cluster/health'),
  );

  heading('MinIO — private buckets, scoped service account');
  check(
    'the scoped app account lists media-private and media-public',
    'pass',
    // The MinIO image is ubi-micro: sh exists, grep does not, so the assertion
    // is mc's own exit status on each bucket.
    shell(
      'jeiger-local-minio',
      `mc alias set app http://minio:9000 '${get('MINIO_APP_ACCESS_KEY')}' ` +
        `'${get('MINIO_APP_SECRET_KEY')}' >/dev/null && ` +
        'mc ls app/media-private >/dev/null && mc ls app/media-public >/dev/null',
    ),
  );
  check(
    'anonymous listing of media-private is refused',
    'fail',
    // Run from a container that has curl; every service shares the compose network.
    shell('jeiger-local-opensearch', 'curl -sf http://minio:9000/media-private/?list-type=2'),
  );

  heading('Mailpit and the trace pipeline');
  check(
    'mailpit is ready on 1025/8025',
    'pass',
    exec('jeiger-local-mailpit', '/mailpit', 'readyz'),
  );
  check(
    'the collector accepts OTLP/HTTP on 4318',
    'pass',
    shell(
      'jeiger-local-opensearch',
      "curl -sf -o /dev/null -X POST -H 'Content-Type: application/json' " +
        `--data '{"resourceSpans":[]}' http://otel-collector:4318/v1/traces`,
    ),
  );
  check(
    'jaeger serves its UI on 16686',
    'pass',
    shell('jeiger-local-opensearch', 'curl -sf -o /dev/null http://jaeger:16686/'),
  );

  if (failures > 0) {
    console.error(`\n${failures} infrastructure check(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll infrastructure checks passed.');
}

function printEndpoints() {
  const get = envReader();
  heading('Endpoints (every one bound to 127.0.0.1)');
  const rows = [
    [
      'PostgreSQL',
      `postgresql://jeiger_api@127.0.0.1:${get('POSTGRES_HOST_PORT')}/${get('POSTGRES_DB')}` +
        ' (sslmode=require)',
    ],
    ['Cassandra', `127.0.0.1:${get('CASSANDRA_HOST_PORT')} (jeiger_api)`],
    ['Redis', `redis://127.0.0.1:${get('REDIS_HOST_PORT')}`],
    ['OpenSearch', `https://127.0.0.1:${get('OPENSEARCH_HOST_PORT')} (admin)`],
    ['MinIO S3', `http://127.0.0.1:${get('MINIO_HOST_PORT')} (${get('MINIO_APP_ACCESS_KEY')})`],
    ['Mailpit UI', `http://127.0.0.1:${get('MAILPIT_UI_HOST_PORT')}`],
    [
      'OTLP',
      `grpc 127.0.0.1:${get('OTEL_GRPC_HOST_PORT')} · http 127.0.0.1:${get('OTEL_HTTP_HOST_PORT')}`,
    ],
    ['Jaeger UI', `http://127.0.0.1:${get('JAEGER_UI_HOST_PORT')}`],
  ];
  const width = Math.max(...rows.map(([name]) => name.length));
  for (const [name, value] of rows) console.log(`  ${name.padEnd(width)}  ${value}`);
}

const commands = { up, down, reset, logs, verify };
const command = process.argv[2] ?? 'up';

if (!Object.hasOwn(commands, command)) {
  console.error(`usage: infra.mjs <${Object.keys(commands).join(' | ')}>`);
  process.exit(1);
}

requireDocker();
ensureEnvFile();
commands[command]();
