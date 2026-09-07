# `infra/docker` — the eight deployable images

PDD §16 names eight deployables. This directory builds them, and
`docker-compose.apps.yml` runs them against the local data plane in `infra/local`.

| Image                 | Source          | Dockerfile            | Target                | Port | Status                         |
| --------------------- | --------------- | --------------------- | --------------------- | ---- | ------------------------------ |
| `api-core`            | `apps/api`      | `api.Dockerfile`      | `api-core`            | 3001 | ✅                             |
| `api-worker`          | `apps/api`      | `api.Dockerfile`      | `api-worker`          | —    | ✅ placeholder process, P07+   |
| `notification-worker` | `apps/api`      | `api.Dockerfile`      | `notification-worker` | —    | ✅ placeholder process, P09    |
| `indexer`             | `apps/api`      | `api.Dockerfile`      | `indexer`             | —    | ✅ placeholder process, P21    |
| `colyseus`            | `apps/game`     | `colyseus.Dockerfile` | `colyseus`            | 2567 | ✅ placeholder process, P59    |
| `web-consumer`        | `apps/web`      | `web.Dockerfile`      | `runtime`             | 3000 | ⛔ not buildable until **P28** |
| `web-business`        | `apps/business` | `web.Dockerfile`      | `runtime`             | 3002 | ⛔ not buildable until **P33** |
| `web-admin`           | `apps/admin`    | `web.Dockerfile`      | `runtime`             | 3003 | ⛔ not buildable until **P31** |

`images.json` is the machine-readable copy of that table and the only place it
is written down: `.github/workflows/ci.yml` derives its build matrix from it,
and `apps/api/test/infra/dockerfiles.test.ts` checks it against the Dockerfiles
on every `pnpm test`.

> **"Placeholder process"** means the image is real — same pinned base, same
> non-root read-only runtime — but the process it runs does nothing yet: it
> logs which deployable it is and idles until SIGTERM. See
> `apps/api/src/worker-entrypoint.ts`. **"Not buildable"** means the app itself
> does not exist yet, so `docker build` would fail; the Dockerfile is written
> and waiting.

## Why three Dockerfiles for eight images

The four API images differ by one line — which `dist/*.js` the process runs — so
they are four **targets** in one file rather than four files that must be kept
identical by hand. BuildKit computes the shared `deps` and `build` stages once
and all four reuse them. The three Next.js images are the same story with a
build argument (`APP`) instead of a target, because Next's standalone output
puts the entry at a per-app path. `colyseus` is on its own: it shares nothing
with the API but the base image, and it is the one deployable with sticky
sessions and its own disruption budget. ADR-013 records this.

## Building

```bash
# One image
docker build -f infra/docker/api.Dockerfile --target api-core -t jeiger/api-core .

# Everything that can be built today
docker compose -f infra/docker/docker-compose.apps.yml build
```

Always from the **repository root** — the build context is the whole workspace,
because a pnpm install needs the lockfile and every workspace manifest.

## Running against `infra/local`

```bash
pnpm infra:up                                                   # data plane first
docker compose -f infra/docker/docker-compose.apps.yml build
docker compose -f infra/docker/docker-compose.apps.yml up -d api-core

curl http://127.0.0.1:3001/api/v1/health/live      # {"status":"ok"}
curl http://127.0.0.1:3001/api/v1/health/ready     # all four stores "up"
```

The application plane joins the data plane's network (`jeiger-local_default`)
rather than defining its own, which is how `postgres`, `redis`, `cassandra`,
`opensearch`, `minio`, `mailpit` and `otel-collector` resolve by name. If the
data plane is down, compose fails with "network not found" — a better error than
a container that starts and cannot resolve anything.

Postgres is reached over **verified** TLS: `infra/local`'s `pg_hba.conf` rejects
an unencrypted connection, and the certificate `pnpm infra:up` mints carries
`DNS:postgres` as well as `DNS:localhost`, so the CA bind-mounted at
`/run/jeiger/certs/ca.crt` verifies from inside the network and from the host.

## The invariants

Every image, without exception:

- **base pinned by digest**, never by a tag — a tag is a mutable pointer;
- **`USER node`** (uid 1000). No image runs as root;
- **application files owned by root**, so the process cannot rewrite the code it
  is executing — which is also what makes `--read-only` work;
- **a `HEALTHCHECK`**, or an explicit `HEALTHCHECK NONE` where there is no
  surface to probe. A probe that always passes is worse than none, because it
  reports health it never checked;
- **no secret in any layer.** `.dockerignore` keeps `.env` files, TLS material
  and `.git` out of the build context entirely, and the only build arguments
  accepted are `NODE_IMAGE`, `APP`, `PORT` and `NEXT_PUBLIC_*` — the last of
  which are inlined into a client bundle and therefore public by definition.
  Anything passed with `--build-arg` is recorded in image history, which is why
  the list is closed and a test enforces it.

`apps/api/test/infra/dockerfiles.test.ts` asserts all of these without needing a
Docker daemon, so they are checked on every `pnpm test` rather than only when
someone builds.

## Bumping the base image

The Node version lives in `.nvmrc`; the digest is pinned in each Dockerfile's
`ARG NODE_IMAGE`. To move both:

```bash
docker buildx imagetools inspect node:<version>-bookworm-slim   # take the index Digest
```

Use the **index** digest (the `application/vnd.oci.image.index.v1+json` one), not
a per-platform manifest digest, or arm64 builds break.

## Adding a deployable

1. Add a stage or a Dockerfile here.
2. Add an entry to `images.json`. CI picks it up on the next run; nothing in the
   workflow needs editing.
3. If the app it builds does not exist yet, set `"buildable": false` and name the
   prompt in `unblockedBy` — the test refuses an unexplained exclusion.
