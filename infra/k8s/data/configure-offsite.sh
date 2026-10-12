#!/usr/bin/env bash
# Replicate the PostgreSQL backup bucket off the cluster, to Contabo Object
# Storage (TASK-096c's "left"; docs/RUNBOOK.md, "What this backup is NOT").
#
#   sudo ./configure-offsite.sh prod          # asks for the endpoint and the keys
#   sudo ./configure-offsite.sh prod --status # what is configured, and its lag
#
# Until this has run, a restore that `03-verify.sh` proves is a restore from
# the same hosts the database runs on: a provider suspension or a fire takes
# the database and its backups together.
#
# What the copy does NOT protect against is a cluster-admin. MinIO keeps the
# Contabo keys in its replication target, so whoever can exec into the MinIO
# pod can read keys that write to the remote bucket (RUNBOOK.md, "What this
# backup is NOT"). Within that limit the rule keeps the remote from following
# a destruction made locally: it replicates `delete-marker` (a marker hides a
# version and destroys nothing, so the remote's listing follows a retention
# expiry) and NOT `delete` — a versioned delete, the permanent removal of one
# version, which would otherwise erase the off-site copy along with the local
# one. Retention on the remote is its own lifecycle rule, not replication.
#
# What it does, inside the MinIO pod (the only pod in `<env>-data` labelled
# `jeiger.com/egress-internet`, which `allow-egress-internet-optin` lets reach
# 443 on public addresses and nothing else):
#
#   1. creates the remote bucket if it is missing and turns versioning on —
#      server-side replication refuses a target without it;
#   2. adds one replication rule on `pg-backups` (existing objects included),
#      the remote named through an `mc` alias, so the Contabo keys are never a
#      command-line argument anywhere;
#   3. prints `mc replicate status`.
#
# The keys are asked at hidden prompts and reach the pod on stdin. MinIO keeps
# them in its own replication target configuration, which is where a running
# replication has to read them from; nothing is written to this repository.
#
# It refuses to add a second rule: changing the target is `mc replicate rm`
# by hand, with RUNBOOK.md open, not a re-run.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ENV_NAME="${1-}"
MODE="${2-configure}"
[[ $ENV_NAME == staging || $ENV_NAME == prod ]] ||
  die 'usage: configure-offsite.sh <staging|prod> [--status]'
case "$MODE" in configure | --status) ;; *) die "unknown argument: ${MODE}" ;; esac

require_root
readonly DATA_NS="${ENV_NAME}-data"
minio_pod="$(kube -n "$DATA_NS" get pods -l app.kubernetes.io/name=minio \
  -o jsonpath='{.items[0].metadata.name}')"
[[ -n $minio_pod ]] || die "no MinIO pod in ${DATA_NS} — run 02-deploy.sh ${ENV_NAME} first."

# in_minio <script> [args…] — sh inside the MinIO container, `mc` configured
# for the local server from the pod's own root credentials (never printed) and
# a writable config directory (the root filesystem is read-only). stdin is
# passed through.
in_minio() {
  local script="$1"
  shift
  kube -n "$DATA_NS" exec -i "$minio_pod" -- sh -c '
    set -eu
    export MC_CONFIG_DIR=/tmp/.mc
    export MC_HOST_v="http://${MINIO_ROOT_USER}:${MINIO_ROOT_PASSWORD}@127.0.0.1:9000"
    '"$script" sh "$@"
}

if [[ $MODE == --status ]]; then
  in_minio 'mc replicate ls v/pg-backups; echo; mc replicate status v/pg-backups' </dev/null
  exit 0
fi

if in_minio 'mc replicate ls v/pg-backups --json' </dev/null | grep -q '"status":"success"'; then
  die "pg-backups already replicates somewhere (--status shows where). Changing the target is
'mc replicate rm' by hand first — see the header."
fi

[[ -t 0 ]] || die 'this asks for keys at hidden prompts: run it in a terminal (ssh -t).'
printf 'Contabo Object Storage — Customer Control Panel → Object Storage → the region\n'
printf 'endpoint (e.g. https://sin1.contabostorage.com) and Access keys.\n\n'
read -rp 'Endpoint URL: ' endpoint
[[ $endpoint =~ ^https://[a-z0-9.-]+$ ]] || die 'expected https://<host>, no path.'
read -rp "Remote bucket [jeiger-${ENV_NAME}-pg-backups]: " bucket
bucket="${bucket:-jeiger-${ENV_NAME}-pg-backups}"
[[ $bucket =~ ^[a-z0-9][a-z0-9.-]{2,62}$ ]] || die 'not a valid bucket name.'
read -rsp 'Access key (not echoed): ' access_key
printf '\n'
read -rsp 'Secret key (not echoed): ' secret_key
printf '\n'
[[ -n $access_key && -n $secret_key ]] || die 'both keys are required.'
[[ $access_key$secret_key != *[@:/]* ]] || die 'a key with @, : or / cannot be carried in an mc alias.'

# The keys are the first two lines of stdin; the endpoint and bucket are
# arguments, being nothing secret.
printf '%s\n%s\n' "$access_key" "$secret_key" | in_minio '
  IFS= read -r ak
  IFS= read -r sk
  host="${1#https://}"
  export MC_HOST_contabo="https://${ak}:${sk}@${host}"
  unset ak sk
  mc mb --ignore-existing "contabo/$2"
  mc version enable "contabo/$2"
  mc version info "contabo/$2" | grep -qi enabled ||
    { echo "the remote bucket refused versioning; replication needs it" >&2; exit 1; }
  mc replicate add v/pg-backups --remote-bucket "contabo/$2" --priority 1 \
    --replicate "delete-marker,existing-objects"
  echo
  mc replicate status v/pg-backups
' "$endpoint" "$bucket"
unset access_key secret_key

log "pg-backups now replicates to ${endpoint}/${bucket}. Check it later with:
  sudo ./configure-offsite.sh ${ENV_NAME} --status"
