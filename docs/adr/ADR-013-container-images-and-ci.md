# ADR-013 — One Dockerfile per runtime family; a manifest drives the CI image matrix

- **Status:** Accepted
- **Date:** 2026-09-07
- **Task:** P06 · TASK-006
- **Refs:** PDD §16 Infrastructure and Deployment · CLAUDE.md (GitHub Actions, Docker, Testing & quality gates) · `infra/docker/images.json` · ADR-002

## Context

PDD §16 names eight deployables: `api-core`, `api-worker`, `notification-worker`, `indexer`, `colyseus`,
`web-consumer`, `web-business`, `web-admin`. The TASK-006 prompt asks for a Dockerfile per image and a CI
pipeline that builds every one of them.

Taken literally that is eight files, but the eight are not eight different builds. Four come from `apps/api`
and differ by a single line — which `dist/*.js` the process runs. Three are Next.js apps that differ by which
workspace is built and which port it serves. Only `colyseus` is genuinely its own thing.

Two further facts shaped the decision, both discovered while implementing:

1. **Three of the eight apps do not exist yet.** `apps/web`, `apps/business` and `apps/admin` are TASK-001
   scaffolds — a single `src/index.ts` exporting a string, no Next.js, no `build` script. Their images cannot
   be built until P28, P33 and P31 create them. CI must not fail because of that, and must not silently
   forget them either.
2. **The integration suite already provisions its own stores.** P05 built a Testcontainers harness
   (`apps/api/test/setup/containers.ts`) pinning PostgreSQL/PostGIS, Redis, Cassandra and OpenSearch by
   digest, and `test/infra/container-images.test.ts` asserts those digests match `infra/local`. The prompt's
   "integration with service containers" predates that.

## Decision

**One Dockerfile per runtime family, one build target or build argument per image.**

- `infra/docker/api.Dockerfile` — shared `base` → `deps` → `build` → `runtime` stages, then four leaf targets
  named `api-core`, `api-worker`, `notification-worker`, `indexer`.
- `infra/docker/colyseus.Dockerfile` — `apps/game`, on its own.
- `infra/docker/web.Dockerfile` — Next.js standalone, parameterised by `ARG APP` and `ARG PORT`.

**`infra/docker/images.json` is the list of deployables**, and the only place it is written down. Each entry
carries `dockerfile`, `target`, `buildArgs`, `port`, `buildable` and `unblockedBy`. `.github/workflows/ci.yml`
derives its build matrix from it with `jq`; `apps/api/test/infra/dockerfiles.test.ts` checks the manifest
against the Dockerfiles, and against PDD §16's closed list of eight, on every `pnpm test`.

**An image whose app does not exist is `"buildable": false` with the prompt that unblocks it.** The test
refuses an entry that is unbuildable and unexplained, so the exclusion cannot quietly become permanent.
P28/P33/P31 each flip one boolean.

**The integration job runs Testcontainers, not GitHub `services:`.** The runner has a Docker daemon; the
harness needs nothing from the workflow.

## Consequences

**Good.**

- The four API images cannot drift apart, because there is nothing to keep in sync. BuildKit computes `deps`
  and `build` once and all four leaf targets reuse them, so building all four costs barely more than one.
- Adding a deployable is a manifest entry. No workflow edit, no matrix to remember.
- The invariants CLAUDE.md calls non-negotiable — digest-pinned base, `USER node`, root-owned application
  files, an explicit `HEALTHCHECK`, a closed list of build arguments — are asserted by a unit test that needs
  no Docker, so they hold on every run rather than on every review.
- One list of container digests for the integration suite and for `pnpm infra:up`, which is what
  `container-images.test.ts` already guarantees. Service containers would have added a second.

**Costs and risks.**

- `docker build` must be given `--target`, and a build that forgets it produces the last stage in the file
  rather than an error. The compose file and CI both always pass it; a human building by hand can get it
  wrong. The README's examples all include it.
- The three web images are written but unproven: nothing has executed `web.Dockerfile`. Its assumptions —
  `output: 'standalone'`, `.next/static` and `public` copied separately, `server.js` at the app's path inside
  the standalone tree — are drawn from Next.js's documented standalone layout, and P28 is where they are first
  tested. Expect to correct it there; that is cheaper than three untested files instead of one.
- `images.json` has no comments, being JSON. Its meaning lives in `infra/docker/README.md` and in the test.

## Alternatives considered

**Eight separate Dockerfiles.** The literal reading of the prompt. Rejected: seven of the eight would be
near-identical copies of two builds, and the failure mode of copy-and-paste infrastructure is that a security
fix lands in some of the copies. The image names survive as build targets, so `--target api-worker` still
names the deployable.

**A hand-written CI matrix.** Rejected because it puts the list of deployables in two places, and the second
one is the one nobody updates.

**Scaffolding minimal Next.js apps now** so all eight images build today. Rejected: it front-runs P28/P31/P33,
adds Next.js and React to three apps for the sake of a green tick, and produces three throwaway pages that
would be deleted by the prompts that own those surfaces.

**GitHub service containers for the integration job.** Rejected: a second set of image pins that nothing keeps
in step with `infra/local`, so the suite would eventually be testing versions no developer runs.
