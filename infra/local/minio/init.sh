#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# One-shot MinIO bootstrap (CLAUDE.md, Media & upload safety: "private
# S3-compatible buckets + CDN with signed URLs").
#
# Both buckets are private. media-public is not "public": it is the bucket
# whose objects are served through the CDN by signed URL, as opposed to
# media-private which never leaves the API. Anonymous access is explicitly
# cleared on both so a MinIO default can never make user media world-readable.
#
# Applications never use the root credentials. A scoped jeiger_app service
# account is created with a policy that reaches these two buckets and nothing
# else — the S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY the apps put in .env.
# ---------------------------------------------------------------------------
set -euo pipefail

alias_name=jeiger
endpoint="${MINIO_ENDPOINT:-http://minio:9000}"

for var in MINIO_ROOT_USER MINIO_ROOT_PASSWORD MINIO_APP_ACCESS_KEY MINIO_APP_SECRET_KEY; do
  if [ -z "${!var:-}" ]; then
    echo "jeiger-init: $var is not set" >&2
    exit 1
  fi
done

echo "jeiger-init: waiting for minio at $endpoint"
until mc alias set "$alias_name" "$endpoint" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1; do
  sleep 2
done

for bucket in media-private media-public; do
  mc mb --ignore-existing "$alias_name/$bucket"
  mc anonymous set none "$alias_name/$bucket"
  # PDD §16 backups: "object-store versioning".
  mc version enable "$alias_name/$bucket"
  echo "jeiger-init: bucket $bucket ready (private, versioned)"
done

policy_file=$(mktemp)
cat > "$policy_file" <<'JSON'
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
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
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
# The third statement reads bucket metadata, no object: it lets the API's boot
# check prove media-private private, as provision.sh does (PRD §12 q1217).

# Every mc admin call below is re-runnable: the object may already exist from a
# previous `pnpm infra:up`, which is not a failure.
mc admin policy create "$alias_name" jeiger-media "$policy_file" || true
mc admin user add "$alias_name" "$MINIO_APP_ACCESS_KEY" "$MINIO_APP_SECRET_KEY" || true
mc admin policy attach "$alias_name" jeiger-media --user "$MINIO_APP_ACCESS_KEY" || true

# Proof the scoped account exists and carries the policy, not a `|| true` lie.
mc admin user info "$alias_name" "$MINIO_APP_ACCESS_KEY"

rm -f "$policy_file"

echo "jeiger-init: minio ready — buckets media-private, media-public; app user $MINIO_APP_ACCESS_KEY"
