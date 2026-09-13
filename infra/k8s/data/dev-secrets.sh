#!/usr/bin/env bash
# Create every Secret the data stores read, with generated values, on a LOCAL
# cluster only.
#
#   ./dev-secrets.sh staging
#
# THIS IS NOT HOW STAGING OR PRODUCTION GET THEIR SECRETS. Those come from
# SealedSecrets (ADR-007) produced by ../bootstrap/seal.sh, and docs/SECRETS.md
# lists every key with the exact command. This script exists so the acceptance
# run in 03-verify.sh can be executed against the k3s-in-Docker cluster without
# a sealing round trip, and it refuses to run anywhere else.
#
# Idempotent in the only way that matters: a Secret that already exists is left
# alone. Regenerating a password under a running database is not a rotation, it
# is an outage — the stores would still be using the old one. `--rotate` exists
# and says what it needs afterwards.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd kubectl openssl

ROTATE=0
ENV_ARG=''
for arg in "$@"; do
  case "$arg" in
    --rotate) ROTATE=1 ;;
    staging | prod) ENV_ARG="$arg" ;;
    *) die "unknown argument: $arg" ;;
  esac
done
require_env_arg "$ENV_ARG"

# ---------------------------------------------------------------------------
# The guard
# ---------------------------------------------------------------------------
# A generated password written into a real cluster is a credential nobody has a
# copy of: the next `helm upgrade` still works, and the first time anybody needs
# to connect by hand they cannot. Worse, the values never reach a password
# manager, so there is nothing to rotate *from*. So: local API servers only.
server="$(kube config view --minify -o jsonpath='{.clusters[0].cluster.server}' 2>/dev/null || printf '')"
case "$server" in
  https://127.0.0.1:* | https://localhost:* | https://host.docker.internal:* | https://0.0.0.0:*) ;;
  *)
    die "refusing to write generated secrets into a cluster at:

  ${server:-<unknown>}

This script is for the local k3s-in-Docker cluster (infra/k8s/bootstrap/local).
Real environments use SealedSecrets — see docs/SECRETS.md and
../bootstrap/seal.sh."
    ;;
esac

log "local cluster at ${server}"
printf '    environment %s → %s, %s\n\n' "$JEIGER_ENV" "$DATA_NS" "$RESTORE_NS"

# 24 bytes of urandom, base64url. Long enough that nothing here is guessable and
# free of the characters that break a psql connection string, a Redis config
# line or a sed replacement.
generate() { openssl rand -base64 24 | tr -d '=+/' | cut -c1-32; }

# ensure_secret <namespace> <name> <type> <key=value>...
ensure_secret() {
  local ns="$1" name="$2" type="$3"
  shift 3
  if ((!ROTATE)) && kube -n "$ns" get secret "$name" >/dev/null 2>&1; then
    skip "${ns}/${name} exists"
    return 0
  fi
  local -a literals=()
  local pair
  for pair in "$@"; do literals+=("--from-literal=${pair}"); done
  kube -n "$ns" create secret generic "$name" \
    --type="$type" "${literals[@]}" \
    --dry-run=client -o yaml | kube apply -f - >/dev/null
  log "${ns}/${name} written"
}

# --- PostgreSQL ------------------------------------------------------------
# `kubernetes.io/basic-auth` with BOTH `username` and `password`: CloudNativePG
# validates the type and both keys, and a plain Opaque Secret is rejected with a
# message about the secret rather than about the type.
for role in api worker indexer game; do
  ensure_secret "$DATA_NS" "pg-jeiger-${role}" kubernetes.io/basic-auth \
    "username=jeiger_${role}" "password=$(generate)"
done

# --- Object storage --------------------------------------------------------
# Three accounts, and the separation is the point (see base/minio/provision.sh):
# root provisions, `object-store-credentials` is what the PostgreSQL backup
# sidecar carries, and `media-object-credentials` is what P38's application pods
# carry. None of them can do the others' job.
ensure_secret "$DATA_NS" minio-root Opaque \
  "MINIO_ROOT_USER=jeiger_minio_admin" "MINIO_ROOT_PASSWORD=$(generate)"

backup_key="jeiger_backups"
backup_secret="$(generate)"
ensure_secret "$DATA_NS" object-store-credentials Opaque \
  "ACCESS_KEY_ID=${backup_key}" "ACCESS_SECRET_KEY=${backup_secret}"

# The SAME credential in the restore namespace, because the restore-verify
# CronJob reads the archive from there. Copied rather than referenced: a Secret
# cannot be read across namespaces, and a ServiceAccount that could would be a
# ServiceAccount that can read the data namespace's secrets.
#
# On a re-run without --rotate the data namespace's secret is authoritative, so
# it is read back rather than regenerated — otherwise the two would drift and
# the restore would fail to authenticate to a bucket the backup can write.
if kube -n "$DATA_NS" get secret object-store-credentials >/dev/null 2>&1; then
  backup_key="$(kube -n "$DATA_NS" get secret object-store-credentials \
    -o jsonpath='{.data.ACCESS_KEY_ID}' | base64 -d)"
  backup_secret="$(kube -n "$DATA_NS" get secret object-store-credentials \
    -o jsonpath='{.data.ACCESS_SECRET_KEY}' | base64 -d)"
fi
kube -n "$RESTORE_NS" create secret generic object-store-credentials \
  --from-literal="ACCESS_KEY_ID=${backup_key}" \
  --from-literal="ACCESS_SECRET_KEY=${backup_secret}" \
  --dry-run=client -o yaml | kube apply -f - >/dev/null
log "${RESTORE_NS}/object-store-credentials mirrored from ${DATA_NS}"

ensure_secret "$DATA_NS" media-object-credentials Opaque \
  "S3_ACCESS_KEY_ID=jeiger_media" "S3_SECRET_ACCESS_KEY=$(generate)"

# --- Cassandra -------------------------------------------------------------
ensure_secret "$DATA_NS" cassandra-credentials Opaque \
  "SUPERUSER_PASSWORD=$(generate)" \
  "API_PASSWORD=$(generate)" \
  "WORKER_PASSWORD=$(generate)" \
  "INDEXER_PASSWORD=$(generate)" \
  "GAME_PASSWORD=$(generate)"

# --- Redis -----------------------------------------------------------------
ensure_secret "$DATA_NS" redis-credentials Opaque \
  "REDIS_PASSWORD=$(generate)"

# --- OpenSearch ------------------------------------------------------------
# The security plugin refuses a weak password: at least 8 characters with an
# upper-case letter, a lower-case letter, a digit and a symbol. `generate`
# produces base64url, which has no symbol, so one is appended — and it is
# appended rather than substituted so the entropy is unchanged.
os_password() { printf '%sA1!' "$(generate)"; }
# METRICS_PASSWORD is P40's: the elasticsearch_exporter Deployment, whose account
# can read counters and cannot read a document (`jeiger_metrics` in
# values/opensearch.values.yaml).
#
# The comment is HERE and not among the arguments below, because a `#` after a
# line continuation is not a comment — it becomes an argument, and every
# continued line after it goes with it. `local/k3s-up.sh` carries the same
# warning about the same mistake.
ensure_secret "$DATA_NS" opensearch-credentials Opaque \
  "ADMIN_PASSWORD=$(os_password)" \
  "API_PASSWORD=$(os_password)" \
  "INDEXER_PASSWORD=$(os_password)" \
  "METRICS_PASSWORD=$(os_password)"

printf '\n'
log 'secrets present. What reads each one:'
cat <<EOF

  ${DATA_NS}/pg-jeiger-{api,worker,indexer,game}
      CloudNativePG: the database owner and the three managed roles
  ${DATA_NS}/minio-root
      the MinIO server, and the provisioning Job — nothing else
  ${DATA_NS}/object-store-credentials
      the Barman Cloud sidecar in every PostgreSQL pod (scope: pg-backups)
  ${RESTORE_NS}/object-store-credentials
      the restore-verify CronJob, reading the same archive
  ${DATA_NS}/media-object-credentials
      P38's application pods, as S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY
  ${DATA_NS}/cassandra-credentials
      the init Job; P38 passes API/WORKER/INDEXER/GAME to the deployables
  ${DATA_NS}/redis-credentials
      every Redis node, every Sentinel, and the HAProxy health check
  ${DATA_NS}/opensearch-credentials
      hashed into internal_users.yml at load time by \${envbc.*}

EOF

if ((ROTATE)); then
  warn "--rotate rewrote the Secrets. NOTHING HAS PICKED THEM UP YET. A running
store keeps the credential it started with, so until these are rolled out the
Secret and the database disagree:

  kubectl -n ${DATA_NS} rollout restart statefulset/redis deployment/redis-haproxy
  kubectl -n ${DATA_NS} delete job cassandra-init minio-provision   # 02-deploy.sh recreates them
  ./02-deploy.sh ${JEIGER_ENV}

CloudNativePG reconciles its own managed roles and needs no restart. OpenSearch
needs securityadmin.sh — docs/RUNBOOK.md has the command."
fi
