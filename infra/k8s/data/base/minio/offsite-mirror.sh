#!/usr/bin/env sh
# ---------------------------------------------------------------------------
# Copy MinIO's three buckets to the off-site bucket (ADR-178 §3, TASK-235).
#
# Run every ten minutes by the `offsite-mirror` CronJob. The target is the
# `offsite-target` Secret that `configure-offsite.sh` writes; until it exists
# every run logs "not configured" and succeeds, so a fresh cluster does not
# fill with failed Jobs.
#
# WHY `mc mirror` AND NOT `mc replicate`. MinIO's server-side bucket replication
# only works between two MinIO deployments ("MinIO server-side replication only
# works between MinIO deployments", mc replicate add); for AWS S3 the MinIO docs
# point at `mc mirror`. The off-site bucket is AWS S3 in N. Virginia, so this
# is a client-side copy, run on a schedule.
#
# What it copies: `pg-backups` (the WAL archive and base backups) and the two
# media buckets, each under its own prefix in the one remote bucket:
#
#   <remote>/pg-backups/…   <remote>/media-private/…   <remote>/media-public/…
#
# `--overwrite --remove`: the remote follows the source, deletions included. On
# a versioned bucket a delete without a version id is a delete MARKER — the
# previous version stays, noncurrent, until the remote's 30-day lifecycle rule
# expires it. The IAM user behind the key has no `s3:DeleteObjectVersion`, so
# neither this job nor a stolen key can destroy a version; the most either can
# do is hide one for 30 days. Retention therefore lives on the remote.
#
# One guard against the one way `--remove` hurts: an EMPTY source bucket (a
# fresh volume, a cluster rebuilt before its data came back) would hide every
# object off-site. A source with no objects is refused, loudly, and that bucket
# is skipped; the others still run.
# ---------------------------------------------------------------------------
set -eu

BUCKETS='pg-backups media-private media-public'

if [ -z "${OFFSITE_ENDPOINT:-}" ] || [ -z "${OFFSITE_BUCKET:-}" ] ||
  [ -z "${OFFSITE_ACCESS_KEY_ID:-}" ] || [ -z "${OFFSITE_SECRET_ACCESS_KEY:-}" ]; then
  echo "offsite-mirror: not configured (no offsite-target Secret) — run configure-offsite.sh"
  exit 0
fi
for var in MINIO_ROOT_USER MINIO_ROOT_PASSWORD; do
  eval "value=\${$var:-}"
  if [ -z "$value" ]; then
    echo "offsite-mirror: $var is not set" >&2
    exit 1
  fi
done

# Retried: k3s's network-policy controller admits a NEW pod's address a few
# seconds after the pod starts, and until then MinIO answers "connection
# refused" (the first live run, 2026-11-12). provision.sh waits the same way.
i=0
until mc alias set local "${MINIO_ENDPOINT:-http://minio:9000}" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -ge 30 ]; then
    echo "offsite-mirror: local MinIO unreachable after 60 s" >&2
    exit 1
  fi
  sleep 2
done
# `--api S3v4` skips mc's signature probe, which lists buckets — a permission
# the backup-only IAM user deliberately lacks (AWS-SETUP.md step 4).
mc alias set offsite "$OFFSITE_ENDPOINT" "$OFFSITE_ACCESS_KEY_ID" "$OFFSITE_SECRET_ACCESS_KEY" --api S3v4 >/dev/null

rc=0
for b in $BUCKETS; do
  if [ -z "$(mc ls --recursive "local/$b" 2>/dev/null | head -n 1)" ]; then
    echo "offsite-mirror: local/$b is empty — refusing to mirror it (--remove would hide every object off-site)" >&2
    rc=1
    continue
  fi
  echo "offsite-mirror: $b -> offsite/$OFFSITE_BUCKET/$b"
  if ! mc mirror --overwrite --remove --retry --summary "local/$b" "offsite/$OFFSITE_BUCKET/$b"; then
    echo "offsite-mirror: $b FAILED" >&2
    rc=1
  fi
done

if [ "$rc" -eq 0 ]; then
  echo "offsite-mirror: ok $(date -u +%Y-%m-%dT%H:%M:%SZ)"
fi
exit "$rc"
