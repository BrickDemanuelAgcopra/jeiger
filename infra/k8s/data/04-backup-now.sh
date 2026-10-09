#!/usr/bin/env bash
# Take a base backup now and wait for it.
#
#   ./04-backup-now.sh staging
#
# Used by 03-verify.sh so the acceptance run does not depend on the 02:00
# schedule, and by docs/RUNBOOK.md before anything risky — an upgrade, a schema
# migration, a manual data fix. It creates an ordinary `Backup` object, which is
# exactly what the ScheduledBackup creates every night, so a backup taken this
# way is indistinguishable from a scheduled one and participates in the same
# retention policy.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd kubectl

require_env_arg "${1-}"
readonly TIMEOUT="${BACKUP_TIMEOUT:-1800}"

name="manual-$(date -u +%Y%m%d-%H%M%S)"

# A COMPLETED BACKUP IS NOT YET A RESTORABLE ONE, and this is the step that
# closes the gap.
#
# A base backup records the WAL position it started at. Recovery replays from
# there, so it needs the segment CONTAINING that position — and a segment is only
# archived once it is full or the server is told to move on. On a busy database
# that happens within minutes and nobody notices. On a quiet one it can be hours,
# and in between, a backup that reports `completed` restores with:
#
#   encountered an error while checking the presence of first needed WAL in the
#   archive: object storage or file not found 00000002000000000000000A
#
# Observed exactly that way by the acceptance run, restoring a backup taken
# seconds earlier against an idle cluster.
#
# `pg_switch_wal()` closes the current segment and starts a new one, which makes
# the archiver upload it. Then we wait for `pg_stat_archiver` to confirm it
# landed, so this script only returns success when the backup it took can
# actually be restored.
force_wal_switch() {
  local primary lsn archived attempts=0
  primary="$(kube -n "$DATA_NS" get pods \
    -l "cnpg.io/cluster=${PG_CLUSTER_NAME},cnpg.io/instanceRole=primary" \
    -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
  if [[ -z $primary ]]; then
    warn 'no primary pod found; cannot force a WAL switch. The backup will not be
restorable until the current WAL segment fills on its own.'
    return 0
  fi

  log 'closing the current WAL segment so the backup is restorable now'
  lsn="$(kube -n "$DATA_NS" exec "$primary" -c postgres -- \
    psql -At -c 'SELECT pg_walfile_name(pg_switch_wal());' 2>/dev/null | tr -d '[:space:]')"
  if [[ -z $lsn ]]; then
    warn 'pg_switch_wal() produced nothing; skipping the archive wait.'
    return 0
  fi

  while ((attempts < 30)); do
    archived="$(kube -n "$DATA_NS" exec "$primary" -c postgres -- \
      psql -At -c 'SELECT last_archived_wal FROM pg_stat_archiver;' 2>/dev/null | tr -d '[:space:]')"
    # String comparison is correct here: WAL file names are fixed-width
    # hexadecimal and sort in the order they were written.
    if [[ -n $archived && ! $archived < $lsn ]]; then
      log "segment ${lsn} is in the archive (last archived: ${archived})"
      return 0
    fi
    attempts=$((attempts + 1))
    sleep 5
  done

  warn "segment ${lsn} was not archived within 150s (last archived: ${archived:-none}).
The backup completed, but a restore will refuse it until that segment lands.
Check the archiver:  kubectl -n ${DATA_NS} exec ${primary} -c postgres -- psql -c 'SELECT * FROM pg_stat_archiver;'"
}

log "creating Backup ${name} for ${DATA_NS}/${PG_CLUSTER_NAME}"

# `method: plugin` is not the default — the default is still `barmanObjectStore`,
# the in-core path that CNPG deprecated in 1.26 and that this cluster does not
# configure. A Backup created without it fails with a message about a missing
# barmanObjectStore configuration, which is true and unhelpful.
cat <<EOF | kube -n "$DATA_NS" apply -f -
apiVersion: postgresql.cnpg.io/v1
kind: Backup
metadata:
  name: ${name}
  labels:
    app.kubernetes.io/part-of: jeiger
    jeiger.com/trigger: manual
spec:
  cluster:
    name: ${PG_CLUSTER_NAME}
  method: plugin
  pluginConfiguration:
    name: ${BARMAN_PLUGIN_NAME}
EOF

log "waiting up to ${TIMEOUT}s"
deadline=$(($(date +%s) + TIMEOUT))
while [[ $(date +%s) -lt $deadline ]]; do
  phase="$(kube -n "$DATA_NS" get backup "$name" -o jsonpath='{.status.phase}' 2>/dev/null || true)"
  case "$phase" in
    completed)
      printf '\n'
      log "backup ${name} completed"
      kube -n "$DATA_NS" get backup "$name" -o custom-columns=\
'NAME:.metadata.name,PHASE:.status.phase,STARTED:.status.startedAt,STOPPED:.status.stoppedAt,METHOD:.spec.method,BEGIN-LSN:.status.beginLSN,END-LSN:.status.endLSN'
      printf '\n'
      force_wal_switch
      exit 0
      ;;
    failed)
      printf '\n'
      kube -n "$DATA_NS" get backup "$name" -o yaml | sed -n '/^status:/,$p' >&2
      die "backup ${name} failed. The archiver's own log is in the plugin sidecar:
  kubectl -n ${DATA_NS} logs ${PG_CLUSTER_NAME}-1 -c plugin-barman-cloud"
      ;;
    *)
      printf '    %s\n' "${phase:-pending}"
      sleep 10
      ;;
  esac
done

die "backup ${name} did not finish within ${TIMEOUT}s (last phase: ${phase:-pending})"
