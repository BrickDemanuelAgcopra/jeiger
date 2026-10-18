#!/usr/bin/env sh
# ---------------------------------------------------------------------------
# Buckets, versioning, lifecycle rules and the two scoped service accounts.
#
# The cluster twin of infra/local/minio/init.sh, with three things that file
# does not have because a laptop does not need them: a bucket for the PostgreSQL
# archive, lifecycle rules, and a second service account so the database's
# backup sidecar cannot read user media.
#
# Re-run on every deploy. Every step is written to converge rather than to
# create, and the end of the script *verifies* rather than trusting a `|| true`.
# ---------------------------------------------------------------------------
set -eu

alias_name=jeiger
endpoint="${MINIO_ENDPOINT:-http://minio:9000}"

for var in MINIO_ROOT_USER MINIO_ROOT_PASSWORD \
  BACKUP_ACCESS_KEY_ID BACKUP_SECRET_ACCESS_KEY \
  MEDIA_ACCESS_KEY_ID MEDIA_SECRET_ACCESS_KEY; do
  eval "value=\${$var:-}"
  if [ -z "$value" ]; then
    echo "minio-provision: $var is not set" >&2
    exit 1
  fi
done

echo "minio-provision: waiting for minio at $endpoint"
i=0
until mc alias set "$alias_name" "$endpoint" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 60 ]; then
    echo "minio-provision: minio did not become reachable within 5 minutes" >&2
    exit 1
  fi
  sleep 5
done

# ---------------------------------------------------------------------------
# Buckets
# ---------------------------------------------------------------------------
# Anonymous access is cleared explicitly on all three, so no MinIO default can
# make user media world-readable. `media-public` then gets one narrow grant
# below (TASK-117e); `media-private` never leaves the API and `pg-backups`
# never leaves the cluster.
#
# Versioning on all three (PDD §16: "object-store versioning"), which is what
# makes an accidental overwrite recoverable — and, on the archive bucket, what
# makes a *deletion* recoverable, including one issued by something that had
# the credentials.
for bucket in pg-backups media-private media-public; do
  mc mb --ignore-existing "$alias_name/$bucket"
  mc anonymous set none "$alias_name/$bucket"
  mc version enable "$alias_name/$bucket"
  echo "minio-provision: bucket $bucket ready (private, versioned)"
done

# `media-public`: anonymous `s3:GetObject` on `media/*` and nothing else
# (TASK-117e, docs/ops/PLAN-public-media-cdn.md). Only an approved photo of a
# public owner type is ever moved into this bucket (`MediaPublicationService`),
# and the chart's `media-origin` reads it so Cloudflare can cache it.
#
#   - No `s3:ListBucket`, so nobody can enumerate the bucket; a missing key is
#     a 403, which `media-origin` answers as 404.
#   - No `s3:GetObjectVersion`, so a `?versionId=` request cannot reach the
#     non-current version an erasure leaves behind for a day (lifecycle below).
#   - "Anonymous" means any pod the NetworkPolicies let reach MinIO. MinIO
#     itself is never exposed outside the cluster.
#
# Written out rather than `mc anonymous set download`, whose exact grant must
# not be assumed. `set-json` replaces the whole bucket policy, so this
# converges on every run, after the `set none` above.
cat > /tmp/policy-media-public-anonymous.json <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": ["*"] },
      "Action": ["s3:GetObject"],
      "Resource": ["arn:aws:s3:::media-public/media/*"]
    }
  ]
}
JSON
mc anonymous set-json /tmp/policy-media-public-anonymous.json "$alias_name/media-public"
echo 'minio-provision: media-public reads media/* anonymously (GetObject only)'

# Object locking is deliberately NOT enabled. It can only be set at bucket
# creation, it cannot be turned off afterwards, and a WORM bucket makes the
# GDPR erasure path (AUTH-6) impossible to satisfy for anything that lands in
# it. The protection it would give against a credential compromise is instead
# the scoped policies below: the backup account cannot delete a version, only
# barman's own retention through the root path can.

# ---------------------------------------------------------------------------
# Lifecycle
# ---------------------------------------------------------------------------
# Versioning without expiry is a bucket that only grows. Two different windows,
# for two different reasons:
#
#   pg-backups        35 days of non-current versions — five days beyond the
#                     ObjectStore's 30-day recovery window, so a version that
#                     barman has marked obsolete is still retrievable for a
#                     working week after it stopped being needed. Shorter than
#                     the window would silently shorten the window.
#
#   media-private     1 day. This one is a privacy decision, not a storage one.
#   media-public      With versioning on, AUTH-6 erasure deletes the *current*
#                     version and leaves a delete marker; the bytes of a
#                     deleted profile photo survive as a non-current version
#                     until something expires them. One day is the shortest
#                     window that still protects against an accidental
#                     overwrite, and it bounds how long "delete my account"
#                     leaves recoverable media behind. PRD §12 carries the
#                     question of whether even a day is acceptable.
#
# `NewerNoncurrentVersions` is not set: it would keep N versions regardless of
# age, which is the opposite of a bound.
#
# `mc ilm rule add` WITH FLAGS, not `mc ilm rule import` with a JSON document.
# The JSON form is the one the S3 documentation shows, and MinIO rejects it —
# "The XML you provided was not well-formed or did not validate against our
# published schema" — for a document that is valid S3 lifecycle configuration.
# The flag form produces the same two actions and prints them back.
#
# `rule rm --all --force` first, because `rule add` APPENDS: without it every
# deploy would add another copy of the same policy and the bucket would end up
# carrying a hundred identical expiry rules. It fails on a bucket that has no
# rules yet, which on a first run is not an error.
#
# One rule with both actions: expire non-current versions after N days, and
# remove a delete marker once nothing is left underneath it. Without the second
# action an erased object leaves its marker behind for ever, and the bucket
# listing grows while holding no data.
set_lifecycle() {
  bucket="$1"
  noncurrent_days="$2"
  mc ilm rule rm --all --force "$alias_name/$bucket" >/dev/null 2>&1 || true
  mc ilm rule add \
    --noncurrent-expire-days "$noncurrent_days" \
    --expire-delete-marker \
    "$alias_name/$bucket"
}

set_lifecycle pg-backups 35
set_lifecycle media-private 1
set_lifecycle media-public 1

# Incomplete multipart uploads are NOT covered by a rule here: `mc ilm rule add`
# has no flag for AbortIncompleteMultipartUpload, and the JSON import path is
# the one MinIO rejects. MinIO expires them itself on a timer
# (`api.stale_uploads_expiry`, 24 h by default), which is the same effect —
# written down so the absence is a decision rather than an oversight.

echo 'minio-provision: lifecycle rules applied'

# ---------------------------------------------------------------------------
# Scoped service accounts
# ---------------------------------------------------------------------------
# Two, not one, and the separation is the point: the credential that the
# PostgreSQL backup sidecar carries is inside every database pod, and it must
# not be able to read a single user photo. Nothing ever uses the root account.
cat > /tmp/policy-backups.json <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:GetBucketLocation"],
      "Resource": ["arn:aws:s3:::pg-backups"]
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"],
      "Resource": ["arn:aws:s3:::pg-backups/*"]
    }
  ]
}
JSON

cat > /tmp/policy-media.json <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:GetBucketLocation"],
      "Resource": ["arn:aws:s3:::media-private", "arn:aws:s3:::media-public"]
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"],
      "Resource": ["arn:aws:s3:::media-private/*", "arn:aws:s3:::media-public/*"]
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetBucketPolicy", "s3:GetBucketPolicyStatus"],
      "Resource": ["arn:aws:s3:::media-private", "arn:aws:s3:::media-public"]
    }
  ]
}
JSON

# The media account's third statement reads bucket metadata and no object:
# it is what lets the API's boot check prove a bucket private. MinIO has no
# ACLs, so the world reaches an object only through a bucket policy, and "no
# policy" is exact; without the read, the only other evidence is an anonymous
# GET of a missing key, whose 403 proves listing refused, not reads (TASK-108m,
# PRD §12 q1217).
#
# `policy create` replaces an existing policy of the same name, so a change to
# either document above converges on the next deploy rather than needing the
# old one removed first.
mc admin policy create "$alias_name" jeiger-backups /tmp/policy-backups.json
mc admin policy create "$alias_name" jeiger-media /tmp/policy-media.json

# `user add` fails if the account exists, which on a re-run is not an error —
# but a *changed* secret has to converge, so the failure path sets the password
# rather than swallowing the result. `svcacct` would be the more modern shape;
# a named user is used because the policy attachment is then visible in
# `mc admin user info`, which is what the verification below reads.
ensure_user() {
  access_key="$1"
  secret_key="$2"
  policy="$3"
  if mc admin user info "$alias_name" "$access_key" >/dev/null 2>&1; then
    mc admin user add "$alias_name" "$access_key" "$secret_key" # converges a rotated secret
  else
    mc admin user add "$alias_name" "$access_key" "$secret_key"
  fi
  mc admin policy attach "$alias_name" "$policy" --user "$access_key" 2>/dev/null ||
    echo "minio-provision: policy $policy already attached to $access_key"
}

ensure_user "$BACKUP_ACCESS_KEY_ID" "$BACKUP_SECRET_ACCESS_KEY" jeiger-backups
ensure_user "$MEDIA_ACCESS_KEY_ID" "$MEDIA_SECRET_ACCESS_KEY" jeiger-media

# ---------------------------------------------------------------------------
# Verification — printed, so the Job's log is the evidence
# ---------------------------------------------------------------------------
echo
echo 'minio-provision: buckets'
mc ls "$alias_name"
for bucket in pg-backups media-private media-public; do
  printf '  %-14s versioning=%s anonymous=%s\n' "$bucket" \
    "$(mc version info "$alias_name/$bucket" | tr '\n' ' ')" \
    "$(mc anonymous get "$alias_name/$bucket" | tr '\n' ' ')"
  mc ilm rule ls "$alias_name/$bucket"
done

echo
echo 'minio-provision: service accounts'
mc admin user info "$alias_name" "$BACKUP_ACCESS_KEY_ID"
mc admin user info "$alias_name" "$MEDIA_ACCESS_KEY_ID"

# Proof the scoped credential actually works and is actually scoped. A policy
# that was created but not attached, or attached to the wrong account, passes
# every check above and fails the first time barman tries to archive a WAL
# segment — at which point pg_wal starts filling.
mc alias set backupcheck "$endpoint" "$BACKUP_ACCESS_KEY_ID" "$BACKUP_SECRET_ACCESS_KEY" >/dev/null
mc ls backupcheck/pg-backups >/dev/null
echo 'minio-provision: backup credential can list pg-backups'
if mc ls backupcheck/media-private >/dev/null 2>&1; then
  echo 'minio-provision: FAIL — the backup credential can read media-private' >&2
  exit 1
fi
echo 'minio-provision: backup credential is refused on media-private (correct)'
mc alias remove backupcheck >/dev/null

echo 'minio-provision: done'
