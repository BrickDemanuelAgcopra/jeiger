#!/usr/bin/env bash
# Point the off-site copy at its bucket (ADR-178 §3, TASK-235; docs/RUNBOOK.md,
# "What this backup is NOT").
#
#   sudo ./configure-offsite.sh prod          # asks for the bucket and the keys, runs the first copy
#   sudo ./configure-offsite.sh prod --status # the target, the last good copy, and the lag
#
# The copy itself is the `offsite-mirror` CronJob (base/minio/offsite-mirror.sh):
# every ten minutes, `mc mirror` of `pg-backups`, `media-private` and
# `media-public` into one S3 bucket, a prefix each. This script writes the one
# thing the CronJob lacks — the `offsite-target` Secret — and proves it works
# by running a copy at once.
#
# WHY NOT `mc replicate` (what this script did before TASK-235): MinIO's
# server-side replication only targets another MinIO deployment, and the
# off-site bucket is AWS S3 (`jeiger-prod-offsite-virginia`, management
# account, us-east-1; docs/ops/AWS-SETUP.md steps 3–4).
#
# Until a copy has succeeded, a restore that `03-verify.sh` proves is a restore
# from the same host the database runs on: losing the host or the account takes
# the database and its backups together.
#
# What the copy does NOT protect against is a cluster-admin: the keys live in a
# Secret in `<env>-data`, readable by anyone who can read Secrets there. The IAM
# user behind them can write and hide (delete-marker) but has no
# `s3:DeleteObjectVersion`, so it cannot destroy a version; the remote bucket's
# 30-day noncurrent-version rule is the retention.
#
# The keys are asked at hidden prompts and reach `kubectl` on stdin; nothing is
# written to this repository or to disk. It refuses to replace an existing
# target: changing it is `kubectl -n <env>-data delete secret offsite-target`
# by hand first, with RUNBOOK.md open.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

ENV_NAME="${1-}"
MODE="${2-configure}"
[[ $ENV_NAME == staging || $ENV_NAME == prod ]] ||
  die 'usage: configure-offsite.sh <staging|prod> [--status]'
case "$MODE" in configure | --status) ;; *) die "unknown argument: ${MODE}" ;; esac

require_root
readonly DATA_NS="${ENV_NAME}-data"
readonly SECRET=offsite-target
readonly CRONJOB=offsite-mirror
# TASK-235 acceptance: replication lag under 15 minutes.
readonly MAX_LAG_MINUTES=15

kube -n "$DATA_NS" get cronjob "$CRONJOB" >/dev/null 2>&1 ||
  die "no CronJob ${CRONJOB} in ${DATA_NS} — run 02-deploy.sh ${ENV_NAME} first."

secret_value() {
  kube -n "$DATA_NS" get secret "$SECRET" -o "jsonpath={.data.$1}" | base64 -d
}

if [[ $MODE == --status ]]; then
  kube -n "$DATA_NS" get secret "$SECRET" >/dev/null 2>&1 ||
    die "not configured: no ${SECRET} Secret in ${DATA_NS}. Run: sudo ./configure-offsite.sh ${ENV_NAME}"
  printf 'target:        %s/%s\n' "$(secret_value OFFSITE_ENDPOINT)" "$(secret_value OFFSITE_BUCKET)"
  last_ok="$(kube -n "$DATA_NS" get cronjob "$CRONJOB" -o jsonpath='{.status.lastSuccessfulTime}')"
  last_run="$(kube -n "$DATA_NS" get cronjob "$CRONJOB" -o jsonpath='{.status.lastScheduleTime}')"
  printf 'last schedule: %s\n' "${last_run:-never}"
  printf 'last success:  %s\n' "${last_ok:-never}"
  printf '\nlatest jobs:\n'
  kube -n "$DATA_NS" get jobs -l app.kubernetes.io/component=offsite-mirror \
    --sort-by=.metadata.creationTimestamp | tail -n 4
  latest="$(kube -n "$DATA_NS" get jobs -l app.kubernetes.io/component=offsite-mirror \
    --sort-by=.metadata.creationTimestamp -o name | tail -n 1)"
  if [[ -n $latest ]]; then
    printf '\n%s, last lines:\n' "$latest"
    kube -n "$DATA_NS" logs "$latest" --tail=12 2>/dev/null || printf '  (no log — pod gone)\n'
  fi
  [[ -n $last_ok ]] || die 'no copy has succeeded yet.'
  lag=$((($(date -u +%s) - $(date -u -d "$last_ok" +%s)) / 60))
  if ((lag > MAX_LAG_MINUTES)); then
    die "off-site copy is ${lag} min behind (limit ${MAX_LAG_MINUTES})."
  fi
  log "off-site lag: ${lag} min (limit ${MAX_LAG_MINUTES})."
  exit 0
fi

if kube -n "$DATA_NS" get secret "$SECRET" >/dev/null 2>&1; then
  die "${SECRET} already exists (--status shows the target). Changing it is
'kubectl -n ${DATA_NS} delete secret ${SECRET}' by hand first — see the header."
fi

[[ -t 0 ]] || die 'this asks for keys at hidden prompts: run it in a terminal.'
printf 'Off-site bucket — docs/ops/AWS-SETUP.md step 11.4 (management account → IAM →\n'
printf 'Users → jeiger-offsite → Security credentials → Create access key).\n\n'
read -rp 'Endpoint URL [https://s3.us-east-1.amazonaws.com]: ' endpoint
endpoint="${endpoint:-https://s3.us-east-1.amazonaws.com}"
[[ $endpoint =~ ^https://[a-z0-9.-]+$ ]] || die 'expected https://<host>, no path.'
read -rp "Remote bucket [jeiger-${ENV_NAME}-offsite-virginia]: " bucket
bucket="${bucket:-jeiger-${ENV_NAME}-offsite-virginia}"
[[ $bucket =~ ^[a-z0-9][a-z0-9.-]{2,62}$ ]] || die 'not a valid bucket name.'
read -rsp 'Access key ID (not echoed): ' access_key
printf '\n'
read -rsp 'Secret access key (not echoed): ' secret_key
printf '\n'
[[ -n $access_key && -n $secret_key ]] || die 'both keys are required.'

b64() { printf '%s' "$1" | base64 -w0; }
# The manifest goes to kubectl on stdin: no key is ever an argument or a file.
kube apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: ${SECRET}
  namespace: ${DATA_NS}
  labels:
    app.kubernetes.io/name: minio
    app.kubernetes.io/component: offsite-mirror
type: Opaque
data:
  OFFSITE_ENDPOINT: $(b64 "$endpoint")
  OFFSITE_BUCKET: $(b64 "$bucket")
  OFFSITE_ACCESS_KEY_ID: $(b64 "$access_key")
  OFFSITE_SECRET_ACCESS_KEY: $(b64 "$secret_key")
EOF
unset access_key secret_key
log "${SECRET} written. Running the first copy now (media included, so it may take a while)…"

job="${CRONJOB}-first-$(date -u +%Y%m%d%H%M%S)"
kube -n "$DATA_NS" create job "$job" --from="cronjob/${CRONJOB}" >/dev/null
# A Job reports Complete or Failed; wait for either, up to the job's own deadline.
for _ in $(seq 1 2160); do
  state="$(kube -n "$DATA_NS" get job "$job" \
    -o jsonpath='{range .status.conditions[?(@.status=="True")]}{.type}{end}')"
  [[ $state == *Complete* || $state == *Failed* ]] && break
  sleep 10
done
kube -n "$DATA_NS" logs "job/${job}" --tail=40 || true
[[ ${state-} == *Complete* ]] ||
  die "the first copy did not complete (${state:-still running}). Read: kubectl -n ${DATA_NS} logs job/${job}"

log "off-site copy works: ${endpoint}/${bucket}. The CronJob repeats it every ten minutes; check with:
  sudo ./configure-offsite.sh ${ENV_NAME} --status"
