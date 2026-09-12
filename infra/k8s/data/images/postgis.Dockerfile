# syntax=docker/dockerfile:1.19
# ---------------------------------------------------------------------------
# The CloudNativePG operand image for JEIGER: PostgreSQL 16 + PostGIS.
#
# WHY THIS FILE EXISTS. JEIGER's relational schema needs four extensions —
# postgis (businesses.geom, venues.geom, every GEO-* radius query), pgcrypto,
# citext and pg_trgm. Three of those are contrib modules that ship with the
# server. PostGIS is not, and there is no current PostGIS operand image to use
# instead:
#
#   ghcr.io/cloudnative-pg/postgis:17-3.5   built 2025-08-14, PostgreSQL 17.5,
#                                           Debian *bullseye* (pgdg110) — the
#                                           distribution CNPG's own container
#                                           project discontinued in Aug 2025.
#
# Shipping that would break CLAUDE.md's "latest stable" rule and its "no
# unresolved high/critical advisories" rule at the same time, on the one
# container that holds every row of transactional truth. So JEIGER maintains
# this file instead: a thin layer over the image CNPG rebuilds every Monday.
# ADR-044 §3; PRD §12 records that this is now a maintained artefact.
#
# WHY IT IS NOT IN infra/docker/. That directory is the eight PDD §16
# deployables, and `apps/api/test/infra/dockerfiles.test.ts` asserts exactly
# that list and that every Dockerfile there ends `USER node`. This is neither a
# deployable nor a Node process — it is a database operand that must run as
# uid 26. Putting it there would mean weakening a test that is currently
# correct.
#
# BUILD (from the repository root, or with images/build-postgis.sh):
#   docker build -f infra/k8s/data/images/postgis.Dockerfile \
#     -t jeiger/postgis:16.15-postgis-3.5 infra/k8s/data/images
#
# CNPG REQUIREMENTS, from its container_images.md, all satisfied by the base:
#   · initdb, postgres, pg_ctl, pg_controldata, pg_basebackup on PATH
#   · proper locale settings
#   · no ENTRYPOINT or CMD needed — the operator replaces them with its own
#     instance manager, which is why nothing here sets one
#   · the image TAG must start with the PostgreSQL major version, because that
#     is how the operator detects it. `latest` is explicitly rejected.
#
# Barman Cloud binaries are deliberately NOT installed: the backup path is the
# CNPG-I Barman Cloud plugin, which runs them in its own sidecar. Installing
# them here would be re-creating the deprecated `system` image.
# ---------------------------------------------------------------------------

# ghcr.io/cloudnative-pg/postgresql:16.15-standard-trixie, resolved to its
# multi-architecture index digest. Kept in step with
# infra/k8s/data/versions.env (POSTGRES_BASE_IMAGE) by build-postgis.sh, which
# passes it in rather than letting the two drift.
ARG POSTGRES_BASE_IMAGE=ghcr.io/cloudnative-pg/postgresql:16.15-standard-trixie@sha256:9f7fe19139f48d8e28c28102d9b3ade70ad1ec720ce287745067bb3b44c9f14b

FROM ${POSTGRES_BASE_IMAGE} AS operand

# The server major, and the single source for the package names below, so a
# major bump cannot half-apply. It is an ARG rather than read from the base
# image because the bake-based `standard` images do NOT set PG_MAJOR in their
# environment — only the deprecated `system` images did, and a `${PG_MAJOR}`
# inherited from nowhere expands to the empty string and installs
# `postgresql--postgis-3`. build-postgis.sh passes POSTGRES_MAJOR from
# versions.env, so the tag, the base and this value cannot disagree.
ARG PG_MAJOR=16

# The base image already runs as uid 26; apt needs root, and the final USER
# restores it.
USER root

# PostGIS 3 for this server major, from the PGDG repository the base image
# already has configured (Suites: trixie-pgdg, Components: main 16).
#
#   --no-install-recommends keeps the documentation, the demo data and a large
#   part of the GDAL tool chain out of a database image.
#
#   postgresql-PG_MAJOR-postgis-3-scripts carries the extension control files
#   (`postgis.control` and friends) that CREATE EXTENSION reads. Without it the
#   shared objects are present and `CREATE EXTENSION postgis` still fails with
#   "extension is not available", which is a confusing way to discover a
#   missing package on a cluster that has already bootstrapped.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    set -eux; \
    apt-get update; \
    apt-get install --yes --no-install-recommends \
        "postgresql-${PG_MAJOR}-postgis-3" \
        "postgresql-${PG_MAJOR}-postgis-3-scripts"; \
    rm -rf /var/lib/apt/lists/*

# Proof, in the build log and in the image, that the four extensions JEIGER's
# migrations issue `CREATE EXTENSION` for are actually available. A build that
# installed the wrong package succeeds and fails at bootstrap otherwise — and a
# cluster that fails at bootstrap has already taken its PVC.
RUN set -eux; \
    for extension in postgis pgcrypto citext pg_trgm; do \
        test -f "/usr/share/postgresql/${PG_MAJOR}/extension/${extension}.control" \
            || { echo "missing extension control file: ${extension}" >&2; exit 1; }; \
    done; \
    grep '^default_version' "/usr/share/postgresql/${PG_MAJOR}/extension/postgis.control"

# Back to the unprivileged account the base image ships and the operator
# expects. uid 26 is postgres on Debian; CNPG's own images use it, and the
# `restricted` Pod Security Standard needs runAsNonRoot to be satisfiable.
USER 26

# The operator overrides both, but declaring them keeps `docker run` on this
# image from silently doing nothing at all.
STOPSIGNAL SIGINT

# The instance manager owns readiness and liveness through the Kubernetes
# probes CNPG configures; a container-level HEALTHCHECK would be a second,
# quieter opinion about the same question. Said out loud rather than inherited.
HEALTHCHECK NONE

LABEL org.opencontainers.image.title="JEIGER PostgreSQL + PostGIS (CloudNativePG operand)" \
      org.opencontainers.image.description="PostgreSQL 16 with PostGIS 3, pgcrypto, citext and pg_trgm, for CloudNativePG. See infra/k8s/data/images/postgis.Dockerfile." \
      org.opencontainers.image.source="https://github.com/cloudnative-pg/postgres-containers" \
      org.opencontainers.image.licenses="PostgreSQL"
