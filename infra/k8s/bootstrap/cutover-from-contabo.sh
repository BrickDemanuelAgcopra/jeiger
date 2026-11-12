#!/usr/bin/env bash
# Move production's data from the Contabo cluster to the single EC2 host
# (ADR-178, TASK-235). Runs ON jeiger-prod-1, as root, from a clone of this
# repository, after 00–07 and infra/k8s/data 01–03 have passed there.
#
#   ./cutover-from-contabo.sh keygen      # once: prints the line to add on jeiger-2
#   ./cutover-from-contabo.sh freeze      # old cluster: apps to 0, KEDA paused, CronJobs suspended
#   ./cutover-from-contabo.sh postgres    # pg_dump on the old primary -> pg_restore here, row counts compared
#   ./cutover-from-contabo.sh minio       # media-private + media-public mirrored (pg-backups is NOT copied)
#   ./cutover-from-contabo.sh deploy      # infra/release/deploy.sh prod <TAG> --ingress (runs the PG + CQL migrations)
#   ./cutover-from-contabo.sh cassandra   # every table of the four keyspaces, COPY TO/FROM, counts compared
#   ./cutover-from-contabo.sh reindex     # OpenSearch rebuilt from PostgreSQL by the indexer image
#   ./cutover-from-contabo.sh all         # freeze postgres minio deploy cassandra reindex, in that order
#
# Inputs (env): OLD_HOST (default brick@84.247.158.99, jeiger-2, which has
# passwordless sudo), TAG (default: the image tag the old prod runs), WORK
# (default /root/cutover). Nothing secret is printed; passwords are read from
# this cluster's Secrets, which are the same sealed values the old cluster holds.
#
# Order matters: the chart's migration hooks create the Cassandra tables, so
# `cassandra` runs after `deploy`; `postgres` runs before `deploy` so the
# migrations find the copied schema and do nothing. OpenSearch is derived data.
# Redis is not copied (sessions and queues; people sign in again).
#
# The access this needs on jeiger-2 (`keygen`) is a key restricted to this
# host's Elastic IP. Remove it afterwards: `remove-key` prints the command.
set -Eeuo pipefail

OLD_HOST="${OLD_HOST:-brick@84.247.158.99}"
WORK="${WORK:-/root/cutover}"
KEY=/root/.ssh/cutover
DATA_NS=prod-data
APP_NS=prod
KEYSPACES=(jeiger_core jeiger_social jeiger_game jeiger_analytics)
MEDIA_BUCKETS=(media-private media-public)
REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
export KUBECONFIG="${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"

log() { printf '==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die 'run as root (sudo -i).'
mkdir -p "$WORK" && chmod 700 "$WORK"

SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ServerAliveInterval=30 "$OLD_HOST")
# okube <kubectl args…> — kubectl on the OLD cluster, through jeiger-2.
okube() { "${SSH[@]}" "sudo -n k3s kubectl $(printf '%q ' "$@")"; }
nkube() { kubectl "$@"; }
secret() { nkube -n "$1" get secret "$2" -o "jsonpath={.data.$3}" | base64 -d; }

pg_primary() { "$1" -n "$DATA_NS" get pod -l cnpg.io/cluster=pg-jeiger,cnpg.io/instanceRole=primary \
  -o jsonpath='{.items[0].metadata.name}'; }

# Exact row counts of every table in `public`, one "table count" per line.
COUNT_SQL="SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1"

cmd_keygen() {
  [[ -f $KEY ]] || ssh-keygen -q -t ed25519 -N '' -C jeiger-prod-1-cutover -f "$KEY"
  ssh-keyscan -t ed25519 "${OLD_HOST#*@}" 2>/dev/null >>/root/.ssh/known_hosts
  log "host key of ${OLD_HOST#*@}: $(ssh-keygen -lf <(ssh-keyscan -t ed25519 "${OLD_HOST#*@}" 2>/dev/null) | awk '{print $2}')"
  log 'add this ONE line to ~/.ssh/authorized_keys of the old host user (it is a public key):'
  printf 'from="3.14.206.214",no-agent-forwarding,no-X11-forwarding %s\n' "$(cat "$KEY.pub")"
}

cmd_remove_key() {
  log 'on your PC, to remove the cutover key from jeiger-2:'
  printf '%s\n' "ssh ${OLD_HOST} \"grep -v 'jeiger-prod-1-cutover' ~/.ssh/authorized_keys > ~/.ssh/ak.tmp && mv ~/.ssh/ak.tmp ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys\""
  shred -u "$KEY" "$KEY.pub" 2>/dev/null || true
}

cmd_check() {
  "${SSH[@]}" 'hostname; sudo -n true && echo sudo-ok' || die "cannot reach ${OLD_HOST} with ${KEY} (run keygen, add the line)."
}

cmd_freeze() {
  cmd_check
  log 'old cluster: pausing KEDA, suspending CronJobs, scaling every prod Deployment to 0'
  okube -n "$APP_NS" annotate scaledobject --all autoscaling.keda.sh/paused-replicas=0 --overwrite || true
  for cj in $(okube -n "$APP_NS" get cronjob -o name); do
    okube -n "$APP_NS" patch "$cj" -p '{"spec":{"suspend":true}}' >/dev/null
  done
  okube -n "$APP_NS" scale deploy --all --replicas=0
  sleep 20
  okube -n "$APP_NS" get pods --no-headers 2>/dev/null | grep -v Completed || log 'old prod: no app pod left running'
}

cmd_postgres() {
  cmd_check
  local old new
  old="$("${SSH[@]}" "sudo -n k3s kubectl -n $DATA_NS get pod -l cnpg.io/cluster=pg-jeiger,cnpg.io/instanceRole=primary -o jsonpath='{.items[0].metadata.name}'")"
  new="$(pg_primary nkube)"
  [[ -n $old && -n $new ]] || die "primary not found (old='${old}', new='${new}')"
  local tables
  tables="$(nkube -n "$DATA_NS" exec "$new" -c postgres -- psql -d jeiger -Atc \
    "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")"
  [[ $tables == 0 || ${FORCE:-0} == 1 ]] || die "the new database already has ${tables} tables; FORCE=1 to restore over them."
  log "pg_dump on old ${old} -> ${WORK}/jeiger.pgdump"
  okube -n "$DATA_NS" exec "$old" -c postgres -- pg_dump -Fc -d jeiger >"${WORK}/jeiger.pgdump"
  log "dump: $(du -h "${WORK}/jeiger.pgdump" | cut -f1)"
  okube -n "$DATA_NS" exec "$old" -c postgres -- psql -d jeiger -Atc "$COUNT_SQL" | sort >"${WORK}/pg-old.counts"
  log "pg_restore into new ${new} (errors about objects that already exist are expected and listed)"
  nkube -n "$DATA_NS" exec -i "$new" -c postgres -- pg_restore -d jeiger --clean --if-exists \
    <"${WORK}/jeiger.pgdump" 2>"${WORK}/pg-restore.err" || true
  grep -c '^pg_restore: error' "${WORK}/pg-restore.err" | xargs -I{} echo '    pg_restore errors: {} (see '"${WORK}"'/pg-restore.err)'
  nkube -n "$DATA_NS" exec "$new" -c postgres -- psql -d jeiger -Atc "$COUNT_SQL" | sort >"${WORK}/pg-new.counts"
  if diff -u "${WORK}/pg-old.counts" "${WORK}/pg-new.counts" >"${WORK}/pg-counts.diff"; then
    log "PostgreSQL: every table's row count matches ($(wc -l <"${WORK}/pg-new.counts") tables)"
  else
    cat "${WORK}/pg-counts.diff"
    die 'PostgreSQL row counts differ (above). Nothing else was touched.'
  fi
}

cmd_minio() {
  cmd_check
  command -v mc >/dev/null || {
    curl -fsSL -o /usr/local/bin/mc https://dl.min.io/client/mc/release/linux-amd64/mc && chmod +x /usr/local/bin/mc
  }
  local user pass
  user="$(secret "$DATA_NS" minio-root MINIO_ROOT_USER)"
  pass="$(secret "$DATA_NS" minio-root MINIO_ROOT_PASSWORD)"
  log 'tunnels: old MinIO on 127.0.0.1:19000 (through jeiger-2), new on 127.0.0.1:29000'
  "${SSH[@]}" -L 19000:127.0.0.1:19000 "sudo -n k3s kubectl -n $DATA_NS port-forward svc/minio 19000:9000" >/dev/null 2>&1 &
  local t1=$!
  nkube -n "$DATA_NS" port-forward svc/minio 29000:9000 >/dev/null 2>&1 &
  local t2=$!
  trap 'kill $t1 $t2 2>/dev/null || true' RETURN
  sleep 6
  export MC_HOST_old="http://${user}:${pass}@127.0.0.1:19000" MC_HOST_new="http://${user}:${pass}@127.0.0.1:29000"
  for b in "${MEDIA_BUCKETS[@]}"; do
    log "mirror ${b}"
    mc mb --ignore-existing "new/${b}" >/dev/null
    mc mirror --overwrite --preserve --quiet "old/${b}" "new/${b}"
    log "  ${b}: old $(mc ls -r "old/${b}" | wc -l) objects, new $(mc ls -r "new/${b}" | wc -l)"
  done
  unset MC_HOST_old MC_HOST_new
}

cmd_deploy() {
  command -v jq >/dev/null || apt-get install -y -qq jq >/dev/null
  local tag="${TAG:-}"
  if [[ -z $tag ]]; then
    cmd_check
    tag="$(okube -n "$APP_NS" get deploy api-core -o jsonpath='{.spec.template.spec.containers[0].image}' | sed 's/.*://')"
  fi
  [[ $tag =~ ^v[0-9] ]] || die "no release tag (got '${tag}'); set TAG=v…"
  log "deploying ${tag} to ${APP_NS} (smoke runs anonymous: the copied smoke account's password is not on this host)"
  cd "$REPO"
  SMOKE_ALLOW_ANONYMOUS=true infra/release/deploy.sh --environment prod --tag "$tag" --ingress
}

cmd_cassandra() {
  cmd_check
  local pw pod_old=cassandra-0 pod_new=cassandra-0 ks t
  pw="$(secret "$DATA_NS" cassandra-credentials SUPERUSER_PASSWORD)"
  ocql() { okube -n "$DATA_NS" exec "$pod_old" -c cassandra -- cqlsh -u cassandra -p "$pw" "$@"; }
  ncql() { nkube -n "$DATA_NS" exec -i "$pod_new" -c cassandra -- cqlsh -u cassandra -p "$pw" "$@"; }
  : >"${WORK}/cql-counts.txt"
  for ks in "${KEYSPACES[@]}"; do
    for t in $(ncql -e "SELECT table_name FROM system_schema.tables WHERE keyspace_name='${ks}';" |
      awk 'NF==1 && $1 != "table_name" && $1 !~ /^-+$/ {print $1}'); do
      log "copy ${ks}.${t}"
      ocql -e "COPY ${ks}.${t} TO '/tmp/cut.csv' WITH HEADER=true;" >/dev/null
      okube -n "$DATA_NS" exec "$pod_old" -c cassandra -- cat /tmp/cut.csv >"${WORK}/${ks}.${t}.csv"
      okube -n "$DATA_NS" exec "$pod_old" -c cassandra -- rm -f /tmp/cut.csv
      nkube -n "$DATA_NS" exec -i "$pod_new" -c cassandra -- sh -c 'cat > /tmp/cut.csv' <"${WORK}/${ks}.${t}.csv"
      ncql -e "COPY ${ks}.${t} FROM '/tmp/cut.csv' WITH HEADER=true;" >/dev/null
      nkube -n "$DATA_NS" exec "$pod_new" -c cassandra -- rm -f /tmp/cut.csv
      printf '%s.%s rows=%s\n' "$ks" "$t" "$(($(wc -l <"${WORK}/${ks}.${t}.csv") - 1))" | tee -a "${WORK}/cql-counts.txt"
    done
  done
  log "Cassandra copied; per-table rows in ${WORK}/cql-counts.txt (TTL and write times are not preserved)"
}

cmd_reindex() {
  log 'rebuilding OpenSearch from PostgreSQL (indexer image, script mode)'
  nkube -n "$APP_NS" exec deploy/indexer -- node dist/modules/search/scripts/reindex.js
}

case "${1:-}" in
  keygen) cmd_keygen ;;
  remove-key) cmd_remove_key ;;
  check) cmd_check ;;
  freeze) cmd_freeze ;;
  postgres) cmd_postgres ;;
  minio) cmd_minio ;;
  deploy) cmd_deploy ;;
  cassandra) cmd_cassandra ;;
  reindex) cmd_reindex ;;
  all) cmd_freeze; cmd_postgres; cmd_minio; cmd_deploy; cmd_cassandra; cmd_reindex
    log 'cutover done. Then: KUBE_API_SERVERS, remove-key, Contabo stays read-only 7 days.' ;;
  *) sed -n '2,27p' "$0"; exit 2 ;;
esac
