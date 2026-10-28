# Local setup

Everything a developer needs to run JEIGER's data plane on one machine. Built by
**P02 · TASK-002**; the deployed topology is `infra/k8s` (P36–P40) and nothing here
is a template for it.

## Prerequisites

| Tool    | Version                    | Notes                               |
| ------- | -------------------------- | ----------------------------------- |
| Node.js | 24.21.0 (`.nvmrc`)         | `nvm use` / `fnm use`               |
| pnpm    | 10.30.3                    | `corepack enable`                   |
| Docker  | Engine 28+ with Compose v2 | Docker Desktop on Windows and macOS |

No host `openssl`, `psql`, `cqlsh` or `mc` is needed: every one of those runs inside
a container.

Give Docker at least **6 GB of memory**. Cassandra and OpenSearch are the JVMs that
matter; both are already capped (`MAX_HEAP_SIZE=1G`, `-Xms512m -Xmx512m`).

## Bring the stack up

```bash
pnpm install
pnpm infra:up
```

`pnpm infra:up` is idempotent and does five things:

1. copies `infra/local/.env.example` to `infra/local/.env` on first run;
2. mints a local CA and a PostgreSQL server certificate into `infra/local/certs/`
   (git-ignored) by running `openssl` inside the pinned postgres image;
3. `docker compose up --wait` for the eight long-running services;
4. runs the two one-shot bootstrap containers — Cassandra roles/keyspaces, MinIO
   buckets and the scoped service account — which sit behind the `init` compose
   profile so a bare `docker compose up` cannot half-apply them;
5. runs `pnpm infra:verify`, which asserts the acceptance criteria below.

| Script              | Effect                                                                   |
| ------------------- | ------------------------------------------------------------------------ |
| `pnpm infra:up`     | start, bootstrap and verify                                              |
| `pnpm infra:down`   | stop the containers, **keep** the volumes                                |
| `pnpm infra:reset`  | destroy containers, volumes and certificates, then run `up` from scratch |
| `pnpm infra:logs`   | follow logs (`pnpm infra:logs postgres` for one service)                 |
| `pnpm infra:verify` | re-run the checks against a running stack                                |

Then, per app:

```bash
cp apps/api/.env.example apps/api/.env
```

The store URLs in every `.env.example` already match these containers. Third-party
values are non-functional placeholders — replace them with your own sandbox
credentials before exercising Stripe, Telnyx (whose keys `.env.example` leaves unset;
locally SMS is the console sink either way), Maps or an LLM provider.

## What is running

Every port is published on `127.0.0.1` only.

| Service                     | Image                                          | Host endpoint                        | Credentials                            |
| --------------------------- | ---------------------------------------------- | ------------------------------------ | -------------------------------------- |
| PostgreSQL 16 + PostGIS 3.5 | `postgis/postgis:16-3.5`                       | `127.0.0.1:5432`                     | `jeiger_api` … (TLS required)          |
| Cassandra 5.0.9             | `cassandra:5.0.9`                              | `127.0.0.1:9042`                     | `jeiger_api` … (PasswordAuthenticator) |
| Redis 8.10.1                | `redis:8.10.1`                                 | `127.0.0.1:6379`                     | `requirepass`                          |
| OpenSearch 3.8              | `opensearchproject/opensearch:3.8.0`           | `https://127.0.0.1:9200`             | `admin` (security plugin on)           |
| MinIO                       | `cgr.dev/chainguard/minio:latest-dev`          | `http://127.0.0.1:9000`              | `jeiger_app` (scoped)                  |
| Mailpit 1.31                | `axllent/mailpit:v1.31.1`                      | SMTP 1025 · UI http://127.0.0.1:8025 | any                                    |
| OTel collector              | `otel/opentelemetry-collector-contrib:0.160.0` | OTLP grpc 4317 · http 4318           | —                                      |
| Jaeger 2.20                 | `jaegertracing/jaeger:2.20.0`                  | UI http://127.0.0.1:16686            | —                                      |

Every image is pinned **by digest** as well as by tag, so a rebuilt upstream tag
cannot silently change what a developer runs.

**MinIO is Chainguard's rebuild** (TASK-108f, PRD §12 q1208): MinIO's own images
can no longer be pulled. The rebuild runs as uid 65532 where the old image ran as
root, so a `minio-data` volume created before 2026-10-09 needs its owner changed
once, with the stack stopped:

```sh
docker compose -f infra/local/docker-compose.yml stop minio
docker run --rm -v jeiger-local_minio-data:/data alpine chown -R 65532:65532 /data
pnpm infra:up
```

## What is enforced, and how

`pnpm infra:verify` proves each of these rather than asserting them in prose.

### PostgreSQL — TLS, per-app roles, no superuser

`infra/local/postgres/pg_hba.conf` allows the container's own unix socket, requires
`hostssl` + SCRAM for every TCP connection, and **rejects** plaintext TCP rather than
downgrading it. Four login roles exist, one per deployable, none of them a superuser
and none able to create databases or roles:

| Role             | Privileges                                                 |
| ---------------- | ---------------------------------------------------------- |
| `jeiger_api`     | owns schema `public` — the identity migrations run as      |
| `jeiger_worker`  | `SELECT/INSERT/UPDATE/DELETE` on present and future tables |
| `jeiger_indexer` | `SELECT` only                                              |
| `jeiger_game`    | `SELECT/INSERT/UPDATE/DELETE`                              |

`ALTER DEFAULT PRIVILEGES` is what keeps this true as the schema grows: a table a
future migration creates is automatically reachable by the right roles with no
follow-up `GRANT` to forget. `postgis`, `pgcrypto` and `citext` are installed at
container init by the superuser, because the application roles cannot install them.

The server key cannot be bind-mounted directly — PostgreSQL refuses a key that is
group- or world-readable, and a Windows or macOS bind mount always presents `0755
root:root`. `infra/local/postgres/entrypoint.sh` installs it as `0600
postgres:postgres` before the real entrypoint runs.

The CA is minted with `openssl req -x509`, which emits `basicConstraints` on its
own. Adding a second copy with `-addext` produced a certificate carrying the
extension **twice**, which X.509 forbids — so OpenSSL and Node both rejected the CA
outright (`unable to verify the first certificate`) and `sslmode=verify-full` could
not work against `infra/local` at all. Fixed in P05 · TASK-005. Certificates minted
before that fix must be regenerated: delete `infra/local/certs/`, run
`pnpm infra:up`, then `docker restart jeiger-local-postgres`.

Connect by hand:

```bash
docker exec -it jeiger-local-postgres \
  psql 'postgresql://jeiger_api:local_dev_pg_api@127.0.0.1:5432/jeiger?sslmode=require'
```

### Cassandra — PasswordAuthenticator, role-scoped keyspaces

The official image maps only a fixed list of `CASSANDRA_*` variables into
`cassandra.yaml`, and `authenticator` is not one of them, so
`infra/local/cassandra/entrypoint.sh` sets `PasswordAuthenticator` and
`CassandraAuthorizer` before the node starts. The bootstrap container then rotates
the published `cassandra`/`cassandra` superuser password, creates the four keyspaces
and grants each role only what its deployable needs:

| Keyspace           | Holds (PDD §5.1)                                                                 |
| ------------------ | -------------------------------------------------------------------------------- |
| `jeiger_core`      | `feed_impressions`, `product_action_log`, `notification_log`, `user_audit_trail` |
| `jeiger_social`    | `messages`, `conversation_timeline`, `swipe_actions`                             |
| `jeiger_game`      | `rps_game_log` (commit/reveal)                                                   |
| `jeiger_analytics` | `analytics_events`                                                               |

Tables are created by the CQL migration runner in P05.

```bash
docker exec -it jeiger-local-cassandra cqlsh -u jeiger_api -p local_dev_cassandra_api
```

Changing a role password in `infra/local/.env` and re-running `pnpm infra:up`
converges it: Cassandra refuses two password changes within 5 s, so the bootstrap
script only issues an `ALTER` for a role that actually fails to log in.

### Redis

`protected-mode yes` and `appendonly yes` come from `infra/local/redis/redis.conf`;
`requirepass` is appended on the command line from `infra/local/.env`, so no
credential is ever committed. AOF matters locally because `rps_cycle_timer` keys and
BullMQ delayed jobs are the mechanism that resolves an RPS forfeit with no client
connected (PDD §9.2) — losing them on restart would hide real bugs.

```bash
docker exec -it jeiger-local-redis redis-cli -a local_dev_redis
```

### OpenSearch

The security plugin stays on, which means TLS with the self-signed demo
certificates and an `admin` password that must pass the plugin's strength rules.
`OPENSEARCH_TLS_REJECT_UNAUTHORIZED=false` in the app `.env` files is what makes a
client accept them. Per-index application roles arrive with the index templates in
P05.

### MinIO

Both buckets are private and versioned. `media-public` is not "public": it is the
bucket the CDN serves by **signed URL**, as opposed to `media-private`, which never
leaves the API. Anonymous access is explicitly cleared on both, so a MinIO default
can never make user media world-readable. Applications use the scoped `jeiger_app`
service account, whose policy reaches those two buckets and nothing else — never the
root credentials.

The MinIO community edition no longer ships the web console; use `mc` or the S3 API.

### Traces

Applications export to the **collector**, never to Jaeger directly, so the local
topology matches staging and prod, where the collector is also where sampling and
attribute redaction live. `infra/local/otel/collector.yaml` already drops
`user.email`, `user.phone`, `enduser.id` and the `authorization`/`cookie` headers:
PDD §17 says a trace carries `eventId`, `gameId` and a _hashed_ `userId`, and that
is enforced here rather than relied upon upstream.

## Environment variables

`packages/config/src/env.schema.ts` is the single declaration of every variable any
deployable reads. Validation is fail-fast and reports every problem at once:

```
Environment validation failed — missing: DATABASE_URL, REDIS_URL; invalid: OTEL_EXPORTER_OTLP_ENDPOINT
```

Secret _values_ never appear in that message. See `packages/config/README.md` for
the schema layout and the tests that keep each `.env.example` in step with it.

Product rules — `rps.best_of`, `event.counter_proposal_max_rounds`,
`costshare.pct_steps`, `masonry_featured_ratio`, `gift.expiry_days` … — are **not**
environment variables. They live in the `config` table (PDD §21).

## Troubleshooting

**`Docker is not reachable`** — start Docker Desktop and re-run.

**A container name is already taken** — an unrelated project on the machine owns it.
Every JEIGER container here is prefixed `jeiger-local-`; if that still collides, set
`COMPOSE_PROJECT_NAME` in `infra/local/.env`.

**OpenSearch exits during startup** — almost always memory. Raise Docker's memory
limit, or lower `OPENSEARCH_JAVA_OPTS` in `infra/local/.env`.

**Postgres will not start after editing certificates** — delete `infra/local/certs/`
and run `pnpm infra:up`; the pair is regenerated. The running container keeps the old
certificate until it is restarted, so follow with `docker restart jeiger-local-postgres`.

**`unable to verify the first certificate` from an app** — the CA predates the P05
fix described above. Regenerate it the same way. `openssl verify -CAfile
infra/local/certs/ca.crt infra/local/certs/server.crt` should print `OK`.

**Cassandra is slow to become healthy** — it is: the healthcheck allows a 90 s start
period, and the bootstrap container waits a further five minutes for the auth tables.

**Start over completely** — `pnpm infra:reset` destroys the volumes and the
certificates. There is no undo.
