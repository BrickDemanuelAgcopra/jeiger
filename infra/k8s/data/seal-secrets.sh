#!/usr/bin/env bash
# Generate and seal the data stores' Secrets for a real environment (TASK-096c).
#
#   sudo ./seal-secrets.sh prod                # the ten Secrets docs/SECRETS.md lists
#   sudo ./seal-secrets.sh prod --ghcr-pull    # the registry credential (asks for the token)
#   sudo ./seal-secrets.sh prod --only <name>  # one store Secret whose file you removed
#
# Runs where `../bootstrap/seal.sh` can reach the cluster's sealed-secrets
# controller — on a server node, as root. It writes SealedSecrets only:
#
#   infra/k8s/secrets/<env>-data/<name>.sealedsecret.yaml
#   infra/k8s/secrets/<env>-restore/{object-store-credentials,ghcr-pull}.sealedsecret.yaml
#
# Applying them is a separate step (`kubectl apply -f`), and committing them is
# safe: they decrypt only inside this cluster, bound to namespace and name.
#
# Every value is generated here with `openssl rand`, written to a 0700 temporary
# directory, handed to seal.sh as `--from-file=` — never as an argument, where
# `ps` and the shell history would see it — and the directory is removed on
# exit. Nothing is printed. The plain values are not kept anywhere: the
# application plane reads them back out of the live Secrets
# (infra/helm/jeiger/docs/SECRETS.md), which is the design, not a loss.
#
# It refuses to overwrite a SealedSecret that already exists: a second run would
# otherwise rotate every password in one go, and the stores only follow some of
# them without a restart. Rotation is one Secret at a time, by hand, with
# docs/RUNBOOK.md open.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ENV_NAME="${1-}"
MODE='stores'
ONLY=''
case "${2-}" in
  '') ;;
  --ghcr-pull) MODE='ghcr-pull' ;;
  # Before anything is applied, a SealedSecret that turns out to be wrong is
  # re-made by deleting its file and sealing just that name. After it has been
  # applied, that is a rotation — docs/RUNBOOK.md, not this flag.
  --only)
    ONLY="${3-}"
    [[ -n $ONLY ]] || die 'usage: seal-secrets.sh <env> --only <secret name>'
    ;;
  *) die "unknown argument: $2" ;;
esac
[[ $ENV_NAME == staging || $ENV_NAME == prod ]] ||
  die 'usage: seal-secrets.sh <staging|prod> [--ghcr-pull | --only <name>]'
# Checked before anything is generated: a name outside this list would match no
# seal() call, and the run would end having sealed nothing (prod operator, #13).
readonly STORE_SECRETS=(pg-jeiger-api pg-jeiger-worker pg-jeiger-indexer pg-jeiger-game
  minio-root object-store-credentials media-object-credentials
  cassandra-credentials redis-credentials opensearch-credentials)
if [[ -n $ONLY ]] && ! printf '%s\n' "${STORE_SECRETS[@]}" | grep -qxF -- "$ONLY"; then
  die "--only takes a store Secret: ${STORE_SECRETS[*]}.
ghcr-pull has its own mode (--ghcr-pull)."
fi

require_root
require_cmd openssl
readonly DATA_NS="${ENV_NAME}-data"
readonly RESTORE_NS="${ENV_NAME}-restore"
readonly SEAL="${BOOTSTRAP_DIR}/seal.sh"
readonly OUT_DIR="${BOOTSTRAP_DIR}/../secrets"

WORK="$(mktemp -d)"
chmod 700 "$WORK"
trap 'rm -rf -- "$WORK"' EXIT

# gen <file> — 32 characters from [A-Za-z0-9], no trailing newline.
gen() { openssl rand -base64 48 | tr -d '\n=+/' | cut -c1-32 | tr -d '\n' >"$1"; }
# ospw <file> — the OpenSearch security plugin wants upper, lower, digit, symbol.
ospw() {
  gen "$1"
  printf 'A1!' >>"$1"
}
put() { printf '%s' "$2" >"$1"; } # put <file> <non-secret value>

sealed_path() { printf '%s/%s/%s.sealedsecret.yaml' "$OUT_DIR" "$1" "$2"; }

# seal <namespace> <name> KEY=file ...
seal() {
  local ns="$1" name="$2" args=() pair
  shift 2
  [[ -z $ONLY || $name == "$ONLY" ]] || return 0
  if [[ -e $(sealed_path "$ns" "$name") ]]; then
    die "$(sealed_path "$ns" "$name") already exists. This script never rotates;
see the header."
  fi
  for pair in "$@"; do args+=("--from-file=${pair%%=*}=${pair#*=}"); done
  "$SEAL" "$ns" "$name" "${args[@]}" >/dev/null
  [[ -s $(sealed_path "$ns" "$name") ]] || die "seal.sh wrote nothing for ${ns}/${name}"
  log "sealed ${ns}/${name}"
}

# CloudNativePG accepts only `kubernetes.io/basic-auth` for a role Secret, and
# seal.sh makes generic ones. The type sits in the template, outside the
# encrypted data, so setting it afterwards does not disturb the seal.
set_type() {
  local file type="$2"
  [[ -z $ONLY || $1 == "$ONLY" ]] || return 0
  file="$(sealed_path "$DATA_NS" "$1")"
  grep -q '^  template:' "$file" || die "no spec.template in ${file}"
  grep -q "^    type: ${type}\$" "$file" && return 0
  sed -i "s#^  template:\$#  template:\n    type: ${type}#" "$file"
  grep -q "^    type: ${type}\$" "$file" || die "could not set the type in ${file}"
}

if [[ $MODE == ghcr-pull ]]; then
  # The registry credential (infra/helm/jeiger/docs/SECRETS.md — `ghcr-pull`;
  # PRD §12 q1210). A classic token with read:packages and nothing else.
  [[ -t 0 ]] || die '--ghcr-pull reads the token from a terminal: run it with ssh -t.'
  read -rp 'GitHub user that owns the token: ' ghcr_user
  [[ $ghcr_user =~ ^[A-Za-z0-9-]+$ ]] || die 'not a GitHub user name.'
  read -rsp 'Token (read:packages only; not echoed): ' ghcr_token
  printf '\n'
  [[ $ghcr_token =~ ^ghp_[A-Za-z0-9]{30,}$ ]] ||
    die 'that does not look like a classic token (ghp_…). Fine-grained tokens cannot pull from GHCR.'
  auth="$(printf '%s:%s' "$ghcr_user" "$ghcr_token" | base64 -w0)"
  printf '{"auths":{"ghcr.io":{"auth":"%s"}}}' "$auth" >"${WORK}/dockerconfigjson"
  unset ghcr_token auth
  for ns in "$DATA_NS" "$RESTORE_NS"; do
    seal "$ns" ghcr-pull ".dockerconfigjson=${WORK}/dockerconfigjson"
    file="$(sealed_path "$ns" ghcr-pull)"
    sed -i 's#^  template:$#  template:\n    type: kubernetes.io/dockerconfigjson#' "$file"
    grep -q '^    type: kubernetes.io/dockerconfigjson$' "$file" || die "could not set the type in ${file}"
  done
  log "done. Apply with: kubectl apply -f $(sealed_path "$DATA_NS" ghcr-pull) -f $(sealed_path "$RESTORE_NS" ghcr-pull)"
  exit 0
fi

# --- PostgreSQL: four roles ---------------------------------------------------
for role in api worker indexer game; do
  put "${WORK}/pg-${role}-user" "jeiger_${role}"
  gen "${WORK}/pg-${role}-pw"
  seal "$DATA_NS" "pg-jeiger-${role}" "username=${WORK}/pg-${role}-user" "password=${WORK}/pg-${role}-pw"
  set_type "pg-jeiger-${role}" kubernetes.io/basic-auth
done

# --- Object storage: three accounts, one of them in two namespaces -----------
put "${WORK}/minio-user" jeiger_minio_admin
gen "${WORK}/minio-pw"
seal "$DATA_NS" minio-root "MINIO_ROOT_USER=${WORK}/minio-user" "MINIO_ROOT_PASSWORD=${WORK}/minio-pw"

put "${WORK}/backup-id" jeiger_backups
gen "${WORK}/backup-key"
for ns in "$DATA_NS" "$RESTORE_NS"; do
  seal "$ns" object-store-credentials "ACCESS_KEY_ID=${WORK}/backup-id" "ACCESS_SECRET_KEY=${WORK}/backup-key"
done

put "${WORK}/media-id" jeiger_media
gen "${WORK}/media-key"
seal "$DATA_NS" media-object-credentials "S3_ACCESS_KEY_ID=${WORK}/media-id" "S3_SECRET_ACCESS_KEY=${WORK}/media-key"

# --- Cassandra ------------------------------------------------------------------
for k in SUPERUSER API WORKER INDEXER GAME; do gen "${WORK}/cass-${k}"; done
seal "$DATA_NS" cassandra-credentials \
  "SUPERUSER_PASSWORD=${WORK}/cass-SUPERUSER" "API_PASSWORD=${WORK}/cass-API" \
  "WORKER_PASSWORD=${WORK}/cass-WORKER" "INDEXER_PASSWORD=${WORK}/cass-INDEXER" \
  "GAME_PASSWORD=${WORK}/cass-GAME"

# --- Redis ----------------------------------------------------------------------
gen "${WORK}/redis"
seal "$DATA_NS" redis-credentials "REDIS_PASSWORD=${WORK}/redis"

# --- OpenSearch -----------------------------------------------------------------
# METRICS is the exporter's read-only account (values/opensearch.values.yaml,
# `jeiger_metrics`); the nodes and the exporter both refuse to start without it.
for k in ADMIN API INDEXER METRICS; do ospw "${WORK}/os-${k}"; done
seal "$DATA_NS" opensearch-credentials \
  "ADMIN_PASSWORD=${WORK}/os-ADMIN" "API_PASSWORD=${WORK}/os-API" \
  "INDEXER_PASSWORD=${WORK}/os-INDEXER" "METRICS_PASSWORD=${WORK}/os-METRICS"

if [[ -n $ONLY ]]; then
  log "done: ${ONLY} only."
else
  log "done: eleven SealedSecrets under ${OUT_DIR}/{${DATA_NS},${RESTORE_NS}}. Next: --ghcr-pull."
fi
