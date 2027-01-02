#!/bin/sh
# ---------------------------------------------------------------------------
# Restore last night's PostgreSQL backup into a scratch namespace and count the
# rows (PDD §16 Backups; the P37 acceptance criterion).
#
# THE POINT. A backup that has never been restored is a hypothesis. WAL archiving
# that silently stopped, a base backup that has been failing for a fortnight, an
# object-store credential that was rotated on one side only, a bucket lifecycle
# rule that expired the wrong versions — every one of those looks exactly like a
# healthy cluster from the outside, and every one is discovered on the morning
# somebody needs the backup. So this runs nightly and either produces a table of
# row counts or fails loudly.
#
# WHAT IT DOES
#   1. create an ObjectStore in the scratch namespace pointing at the SAME
#      bucket, read-only, and a Cluster that bootstraps by recovery from it
#   2. wait for that cluster to come up — which is the restore
#   3. count every table in the public schema, and print the counts
#   4. delete the cluster and its volumes, always, including on failure
#
# WHAT IT IS NOT. It does not prove the backup is off-site, and it cannot: it
# reads the same object store the archive was written to. docs/RUNBOOK.md
# § "What this backup is not" says what covers that.
# ---------------------------------------------------------------------------
set -eu

: "${SOURCE_NAMESPACE:?SOURCE_NAMESPACE is required}"
: "${SOURCE_CLUSTER:?SOURCE_CLUSTER is required}"
: "${RESTORE_CLUSTER:=pg-restore-verify}"
: "${OBJECT_STORE_ENDPOINT:?OBJECT_STORE_ENDPOINT is required}"
: "${OBJECT_STORE_PATH:?OBJECT_STORE_PATH is required}"
: "${DATABASE_NAME:=jeiger}"
: "${RESTORE_TIMEOUT:=1800}"
: "${RESTORE_STORAGE:=20Gi}"
: "${STORAGE_CLASS:=jeiger-data}"
: "${OPERAND_IMAGE:?OPERAND_IMAGE is required}"
# A private operand image (production pulls from GHCR) needs its pull Secret in
# THIS namespace; a local image does not, so it is optional (TASK-096c).
pull_secrets=''
if [ -n "${IMAGE_PULL_SECRET-}" ]; then
  pull_secrets="  imagePullSecrets:
    - name: ${IMAGE_PULL_SECRET}"
fi

started_at="$(date -u +%FT%TZ)"
echo "backup-verify: run started ${started_at}"
echo "backup-verify: source ${SOURCE_NAMESPACE}/${SOURCE_CLUSTER}, archive ${OBJECT_STORE_PATH}"

# --- always clean up -------------------------------------------------------
# A restore that is left behind holds a PVC and a pod in a namespace whose whole
# purpose is to be empty, and the next run then fails on a name that already
# exists. `trap` rather than a tidy-up at the end, so a timeout, a failed
# restore and a killed pod all reach the same path.
cleanup() {
  status=$?
  echo
  echo 'backup-verify: cleaning up the scratch cluster'
  kubectl delete cluster "$RESTORE_CLUSTER" --ignore-not-found --wait=true --timeout=300s || true
  kubectl delete objectstore "${RESTORE_CLUSTER}-source" --ignore-not-found || true
  # CloudNativePG does not delete an instance's PVC when the Cluster goes: that
  # is deliberate, so a mistaken `kubectl delete cluster` in production is
  # recoverable. Here the volume is scratch by definition and leaving it would
  # fill the node one restore at a time.
  kubectl delete pvc -l "cnpg.io/cluster=${RESTORE_CLUSTER}" --ignore-not-found || true
  echo "backup-verify: run finished $(date -u +%FT%TZ) with status ${status}"
  exit "$status"
}
trap cleanup EXIT INT TERM

# A previous run that was killed between creating and cleaning up.
kubectl delete cluster "$RESTORE_CLUSTER" --ignore-not-found --wait=true --timeout=300s
kubectl delete objectstore "${RESTORE_CLUSTER}-source" --ignore-not-found
kubectl delete pvc -l "cnpg.io/cluster=${RESTORE_CLUSTER}" --ignore-not-found

# --- 1. the manifests ------------------------------------------------------
cat <<EOF | kubectl apply -f -
apiVersion: barmancloud.cnpg.io/v1
kind: ObjectStore
metadata:
  name: ${RESTORE_CLUSTER}-source
spec:
  configuration:
    destinationPath: ${OBJECT_STORE_PATH}
    endpointURL: ${OBJECT_STORE_ENDPOINT}
    s3Credentials:
      accessKeyId:
        name: object-store-credentials
        key: ACCESS_KEY_ID
      secretAccessKey:
        name: object-store-credentials
        key: ACCESS_SECRET_KEY
---
apiVersion: postgresql.cnpg.io/v1
kind: Cluster
metadata:
  name: ${RESTORE_CLUSTER}
spec:
  # One instance. This is a read-once copy; a replica would double the restore
  # time and the disk for no additional assurance.
  instances: 1
  imageName: ${OPERAND_IMAGE}
  imagePullPolicy: IfNotPresent
${pull_secrets}
  enableSuperuserAccess: false
  # NO \`plugins\` STANZA, and that is load-bearing: with one, the restored
  # cluster would start archiving ITS OWN WAL into the production archive under
  # the same server name, corrupting the timeline history of the thing it was
  # meant to verify. Recovery reads through \`externalClusters\`, which is the
  # read-only direction.
  storage:
    storageClass: ${STORAGE_CLASS}
    size: ${RESTORE_STORAGE}
  # CPU request 100m (was 250m): on the one 4-vCPU EC2 host the stores, apps and
  # observability already ask ~3.65 cores, and 250m left this pod Pending
  # ("Insufficient cpu") in the TASK-235 restore test, so the nightly check
  # would never have run. A replay needs little reserved; the 2-core limit stays.
  # 25m since TASK-341: on the 2-vCPU \`r7i.large\` about 0.1 CPU is unreserved,
  # and this pod with its Barman sidecar at the namespace default asked 0.2 —
  # Pending again, found by 03-verify.sh on 2027-01-02.
  resources:
    requests:
      cpu: 25m
      memory: 512Mi
    limits:
      cpu: '2'
      memory: 2Gi
  bootstrap:
    recovery:
      source: archive
  externalClusters:
    - name: archive
      plugin:
        name: barman-cloud.cloudnative-pg.io
        parameters:
          barmanObjectName: ${RESTORE_CLUSTER}-source
          # The server name inside the bucket — the SOURCE cluster's name, not
          # this one's. Get it wrong and the restore reports "no backup found"
          # against a bucket that is full of backups.
          serverName: ${SOURCE_CLUSTER}
EOF

# --- 2. wait for the restore ----------------------------------------------
echo "backup-verify: waiting up to ${RESTORE_TIMEOUT}s for the restore"
deadline=$(($(date +%s) + RESTORE_TIMEOUT))
ready=''
while [ "$(date +%s)" -lt "$deadline" ]; do
  phase="$(kubectl get cluster "$RESTORE_CLUSTER" -o jsonpath='{.status.phase}' 2>/dev/null || true)"
  instances="$(kubectl get cluster "$RESTORE_CLUSTER" -o jsonpath='{.status.readyInstances}' 2>/dev/null || true)"
  case "$phase" in
    'Cluster in healthy state')
      if [ "${instances:-0}" -ge 1 ] 2>/dev/null; then
        ready=1
        break
      fi
      ;;
    *'failed'* | *'Failed'*)
      echo "backup-verify: the restore failed — phase: ${phase}" >&2
      kubectl describe cluster "$RESTORE_CLUSTER" >&2 || true
      kubectl logs -l "cnpg.io/cluster=${RESTORE_CLUSTER}" --tail=100 --all-containers >&2 || true
      exit 1
      ;;
  esac
  echo "backup-verify:   phase=${phase:-<none>} ready=${instances:-0}"
  sleep 15
done

if [ -z "$ready" ]; then
  echo "backup-verify: the restore did not complete within ${RESTORE_TIMEOUT}s" >&2
  kubectl describe cluster "$RESTORE_CLUSTER" >&2 || true
  kubectl logs -l "cnpg.io/cluster=${RESTORE_CLUSTER}" --tail=200 --all-containers >&2 || true
  exit 1
fi

primary="$(kubectl get pods -l "cnpg.io/cluster=${RESTORE_CLUSTER},cnpg.io/instanceRole=primary" \
  -o jsonpath='{.items[0].metadata.name}')"
[ -n "$primary" ] || {
  echo 'backup-verify: the cluster is healthy but has no primary pod' >&2
  exit 1
}
echo "backup-verify: restored, primary is ${primary}"

# --- 3. what came back -----------------------------------------------------
# `psql` runs inside the restored pod as the local superuser over the peer
# socket, then drops to `jeiger_backup_verify` — a NOLOGIN, SELECT-only role
# that bootstrap.sql creates in the source database and which is therefore
# present in every restore of it. The counts are taken with exactly the
# privileges a read-only auditor would have.
echo
echo '=============================================================='
echo " restored from ${OBJECT_STORE_PATH} (server ${SOURCE_CLUSTER})"
echo '=============================================================='

# `kubectl exec -i`, NOT `kubectl exec`. Without `-i` kubectl does not attach
# stdin, so a heredoc piped into it reaches nothing: psql reads EOF, prints
# nothing and exits 0. The section then shows an empty line where the evidence
# should be and the job still passes. The `-c` forms further down are unaffected.
#
# `pg_postmaster_start_time` is when this restored instance came up, not when
# the backup was taken — the backup's own time is in the Backup object's status
# in the source namespace, which `03-verify.sh` prints. What is worth asserting
# here is that the restored cluster has a schema, the PostGIS extension the
# application's geo queries need, and a plausible size.
kubectl exec -i "$primary" -c postgres -- psql -d "$DATABASE_NAME" -At <<'SQL'
SELECT 'server version:  ' || current_setting('server_version');
SELECT 'database size:   ' || pg_size_pretty(pg_database_size(current_database()));
SELECT 'postgis:         ' || coalesce((SELECT extversion FROM pg_extension WHERE extname = 'postgis'), 'MISSING');
SELECT 'data checksums:  ' || current_setting('data_checksums');
SQL

echo
echo 'row counts (public schema, exact):'
# `query_to_xml` runs a real COUNT(*) per table inside one statement, so the
# numbers are exact rather than the planner's `n_live_tup` estimate — which on a
# freshly restored cluster that has never been analysed is zero for everything
# and would make a failed restore look identical to a successful one.
kubectl exec -i "$primary" -c postgres -- psql -d "$DATABASE_NAME" -P pager=off <<'SQL'
SET ROLE jeiger_backup_verify;
SELECT
    c.relname AS table_name,
    (xpath(
      '/row/cnt/text()',
      query_to_xml(format('SELECT count(*) AS cnt FROM public.%I', c.relname), false, true, '')
    ))[1]::text::bigint AS rows
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname <> 'spatial_ref_sys'
ORDER BY 2 DESC, 1;
SQL

# --- 4. assert, rather than merely print -----------------------------------
# A restore that produces an empty database is a restore that "succeeded", so
# something has to separate the two. COUNTING TABLES IS THE WRONG TEST: a
# staging database against which `pnpm db:migrate` has never run legitimately has
# none, and a check that fails on that cries wolf every night until somebody
# turns it off.
#
# What the restore must carry is the work `bootstrap.sql` did at initdb — four
# extensions and the application roles. Those exist from the cluster's first
# second, so their absence means the base backup is of something that is not this
# database, or recovery stopped before it replayed far enough. Whether the
# application schema is on top of them is a separate question, reported rather
# than asserted.
extensions="$(kubectl exec "$primary" -c postgres -- psql -d "$DATABASE_NAME" -At -c \
  "SELECT count(*) FROM pg_extension
   WHERE extname IN ('postgis','pgcrypto','citext','pg_trgm');" | tr -d '\r')"
roles="$(kubectl exec "$primary" -c postgres -- psql -At -c \
  "SELECT count(*) FROM pg_roles
   WHERE rolname IN ('jeiger_api','jeiger_worker','jeiger_indexer','jeiger_game');" | tr -d '\r')"
table_count="$(kubectl exec "$primary" -c postgres -- psql -d "$DATABASE_NAME" -At -c \
  "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'spatial_ref_sys';" | tr -d '\r')"

echo
echo "backup-verify: ${extensions}/4 extensions, ${roles}/4 application roles, ${table_count} application tables"

failed=0
if [ "${extensions:-0}" -ne 4 ] 2>/dev/null; then
  echo "backup-verify: FAIL - the restored database has ${extensions:-0} of the four
extensions bootstrap.sql installs. This is not a restore of the JEIGER database,
or recovery stopped before replaying initdb." >&2
  failed=1
fi
if [ "${roles:-0}" -ne 4 ] 2>/dev/null; then
  echo "backup-verify: FAIL - the restored cluster has ${roles:-0} of the four
application roles. Same conclusion as above." >&2
  failed=1
fi
[ "$failed" -eq 0 ] || exit 1

migrations="$(kubectl exec "$primary" -c postgres -- psql -d "$DATABASE_NAME" -At -c \
  "SELECT count(*) FROM migrations;" 2>/dev/null | tr -d '\r' || true)"
if [ -n "$migrations" ]; then
  echo "backup-verify: ${migrations} applied migrations recorded"
elif [ "${table_count:-0}" -eq 0 ]; then
  # Reported, NOT failed. It is the correct state for a cluster that has been
  # deployed and not yet migrated, and P38's pre-deploy migration job is what
  # changes it. Once there are tables, their counts above are the real evidence.
  echo 'backup-verify: NOTE - no application schema in this restore. Expected
until `pnpm db:migrate` has run against the source cluster (P38 runs it as a
pre-deploy job); after that, an empty public schema here would be a real failure.'
else
  echo 'backup-verify: WARNING - tables exist but there is no `migrations` table,
which means the schema did not come from this repository`s migration runner.' >&2
fi

echo
echo 'backup-verify: PASS - the latest backup restores, and carries the extensions
and roles the source cluster was bootstrapped with.'
