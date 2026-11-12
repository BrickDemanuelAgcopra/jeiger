#!/usr/bin/env bash
# The acceptance checks for P37 · TASK-037, as something that runs.
#
#   ./03-verify.sh staging
#   ./03-verify.sh staging --quick     # skip the backup and the restore
#
# The task states three criteria, and checks 3, 5 and 6 are those three:
#
#   · all StatefulSets Ready in staging
#   · backup CronJob run succeeds and restore-verify logs row counts
#   · replication-lag metric visible
#
# The rest is what makes those meaningful: a cluster where the replica is not
# actually streaming, a Cassandra where authorisation is off, a Redis that
# answers without a password or an object store reachable from the internet
# would each pass the three criteria as written.
#
# Everything it prints is the evidence. Redirect it into evidence/.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require_cmd kubectl

QUICK=0
ENV_ARG=''
for arg in "$@"; do
  case "$arg" in
    --quick) QUICK=1 ;;
    staging | prod) ENV_ARG="$arg" ;;
    *) die "unknown argument: $arg" ;;
  esac
done
require_env_arg "$ENV_ARG"

PASS=0
FAIL=0
pass() {
  printf '%s  PASS%s  %s\n' "$C_GREEN" "$C_OFF" "$*"
  PASS=$((PASS + 1))
}
fail() {
  printf '%s  FAIL%s  %s\n' "$C_RED" "$C_OFF" "$*"
  FAIL=$((FAIL + 1))
}

# Run a command inside a store, quietly, returning its output.
in_pod() {
  local pod="$1" container="$2"
  shift 2
  kube -n "$DATA_NS" exec "$pod" -c "$container" -- "$@" 2>/dev/null
}

# metrics_of <pod> <port> — the body of <pod>:<port>/metrics, or nothing.
#
# Through the API server's pod proxy first, which needs nothing installed on
# either side. On a multi-node cluster the namespace's `default-deny` refuses
# it — the API server dials the pod from another node and no policy admits
# that — so the first production run (2026-10-12) got a 502 for every exporter
# and read it as "no metrics". Then from INSIDE the namespace, which
# `allow-intra-namespace` admits: the PostgreSQL primary's `postgres` container
# is the one image here known to carry bash, and bash's /dev/tcp needs no curl.
# The HTTP headers end at the first blank line.
metrics_of() {
  local pod="$1" port="$2" body ip client
  body="$(kube get --raw \
    "/api/v1/namespaces/${DATA_NS}/pods/${pod}:${port}/proxy/metrics" 2>/dev/null || true)"
  if [[ -n $body ]]; then
    printf '%s\n' "$body"
    return 0
  fi
  ip="$(kube -n "$DATA_NS" get pod "$pod" -o jsonpath='{.status.podIP}' 2>/dev/null || true)"
  client="$(kube -n "$DATA_NS" get pods \
    -l "cnpg.io/cluster=${PG_CLUSTER_NAME},cnpg.io/instanceRole=primary" \
    -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
  [[ -n $ip && -n $client ]] || return 0
  # shellcheck disable=SC2016 # expanded by the pod's bash, not this one
  in_pod "$client" postgres bash -c \
    'exec 3<>"/dev/tcp/$0/$1" && printf "GET /metrics HTTP/1.0\r\nHost: %s\r\n\r\n" "$0" >&3 && cat <&3' \
    "$ip" "$port" | tr -d '\r' | sed '1,/^$/d' || true
}

secret_value() {
  kube -n "$DATA_NS" get secret "$1" -o jsonpath="{.data.$2}" | base64 -d
}

printf 'JEIGER — data stores acceptance\n'
printf '===============================\n\n'
printf 'P37 . TASK-037 . infra/k8s/data . %s\n' "$(date -u '+%Y-%m-%d %H:%M:%SZ')"
printf 'environment: %s (%s, %s)\n' "$JEIGER_ENV" "$DATA_NS" "$RESTORE_NS"
printf 'kubeconfig:  %s\n' "${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
printf 'context:     %s\n\n' "$(kube config current-context 2>/dev/null || printf '(in-cluster)')"

# ===========================================================================
log '1. operators'
# ===========================================================================
kube -n "$CNPG_NAMESPACE" get deployment -o wide
printf '\n'
for deployment in cnpg-cloudnative-pg barman-cloud; do
  if [[ "$(kube -n "$CNPG_NAMESPACE" get deployment "$deployment" \
    -o jsonpath='{.status.readyReplicas}' 2>/dev/null)" == '1' ]]; then
    pass "${deployment} is available"
  else
    fail "${deployment} is not available"
  fi
done
printf '\n'

# ===========================================================================
log '2. workloads'
# ===========================================================================
kube -n "$DATA_NS" get statefulset,deployment -o wide
printf '\n'
kube -n "$DATA_NS" get pods -o wide
printf '\n'

# THE FIRST ACCEPTANCE CRITERION: "all StatefulSets Ready".
# `readyReplicas == replicas` rather than `kubectl rollout status`, because a
# StatefulSet whose last pod is Pending for want of a node reports a rollout
# that is merely still in progress, indefinitely.
for sts in minio "$CASSANDRA_STS" "$REDIS_STS" "$OPENSEARCH_STS"; do
  desired="$(kube -n "$DATA_NS" get statefulset "$sts" -o jsonpath='{.spec.replicas}' 2>/dev/null || true)"
  ready="$(kube -n "$DATA_NS" get statefulset "$sts" -o jsonpath='{.status.readyReplicas}' 2>/dev/null || true)"
  if [[ -n $desired && ${ready:-0} == "$desired" ]]; then
    pass "statefulset/${sts} ${ready}/${desired} Ready"
  else
    fail "statefulset/${sts} ${ready:-0}/${desired:-?} Ready"
  fi
done
# The replica counts the environment is MEANT to run (lib.sh, EXPECT_*), so a
# StatefulSet scaled to the wrong number fails here rather than passing as
# "all of what exists is Ready".
for expected in "${CASSANDRA_STS}=${EXPECT_CASSANDRA_NODES}" "${REDIS_STS}=${EXPECT_REDIS_NODES}" \
  "${OPENSEARCH_STS}=${EXPECT_OPENSEARCH_NODES}"; do
  sts="${expected%%=*}"
  want="${expected#*=}"
  desired="$(kube -n "$DATA_NS" get statefulset "$sts" -o jsonpath='{.spec.replicas}' 2>/dev/null || true)"
  if [[ $desired == "$want" ]]; then
    pass "statefulset/${sts} runs ${want} replica(s), as ${JEIGER_ENV} should"
  else
    fail "statefulset/${sts} runs ${desired:-?} replica(s), expected ${want} in ${JEIGER_ENV}"
  fi
done
if ((EXPECT_REDIS_SENTINEL)); then
  ready="$(kube -n "$DATA_NS" get deployment redis-haproxy -o jsonpath='{.status.readyReplicas}' 2>/dev/null || true)"
  if [[ ${ready:-0} -ge 1 ]]; then
    pass "deployment/redis-haproxy ${ready} Ready"
  else
    fail 'deployment/redis-haproxy has no ready replica'
  fi
else
  # One Redis, no router (ADR-178): a proxy left behind by an older apply would
  # be a second path to Redis that nothing verifies.
  if kube -n "$DATA_NS" get deployment redis-haproxy >/dev/null 2>&1; then
    fail "deployment/redis-haproxy still exists in ${DATA_NS}; ${JEIGER_ENV} runs no proxy"
  else
    pass "no redis-haproxy in ${DATA_NS} (one Redis, no Sentinel)"
  fi
fi
printf '\n'

# ===========================================================================
log '3. hardening'
# ===========================================================================
# A LoadBalancer or a NodePort next to a database is the one internet exposure a
# NetworkPolicy cannot see, because a NodePort arrives as the node's own
# traffic. P36's quota forbids both; this asserts it in the data AND restore
# namespaces rather than trusting that the quota was applied to each.
for ns in "$DATA_NS" "$RESTORE_NS"; do
  if kube -n "$ns" create service loadbalancer should-not-exist --tcp=5432:5432 \
    --dry-run=server >/dev/null 2>&1; then
    fail "${ns} accepted a LoadBalancer Service — the quota is not in force"
  else
    pass "${ns} refuses a LoadBalancer Service"
  fi
  if kube -n "$ns" create service nodeport should-not-exist --tcp=5432:5432 \
    --dry-run=server >/dev/null 2>&1; then
    fail "${ns} accepted a NodePort Service"
  else
    pass "${ns} refuses a NodePort Service"
  fi
done

# No Service of either type actually exists, which is the other half: the quota
# stops a new one, and this proves none predates it.
exposed="$(kube -n "$DATA_NS" get services \
  -o jsonpath='{range .items[?(@.spec.type!="ClusterIP")]}{.metadata.name}={.spec.type}{"\n"}{end}')"
if [[ -z $exposed ]]; then
  pass 'every Service in the data namespace is ClusterIP'
else
  fail "a Service is not ClusterIP: ${exposed}"
fi

# Pod Security Standards were not pre-weakened for these workloads (P36 left
# that as PRD §12 question 187). This is the answer.
for ns in "$DATA_NS" "$RESTORE_NS"; do
  level="$(kube get namespace "$ns" -o jsonpath='{.metadata.labels.pod-security\.kubernetes\.io/enforce}')"
  if [[ $level == 'restricted' ]]; then
    pass "${ns} still enforces restricted"
  else
    fail "${ns} enforces '${level}'"
  fi
done

# ADMISSION IS LIVE, proved by being refused. The namespace enforcing
# `restricted` (above) and a root container being rejected (here) together mean
# that every pod which IS running in this namespace is non-root, has no
# privilege escalation and drops every capability — because nothing else could
# have been admitted. That is a stronger argument than walking each pod's
# securityContext, and unlike a JSON walk it needs no interpreter installed on
# whatever host runs this script.
root_pod="$(
  cat <<'ROOTPOD'
apiVersion: v1
kind: Pod
metadata:
  name: should-not-be-admitted
spec:
  containers:
    - name: root
      image: busybox
      securityContext:
        runAsUser: 0
        privileged: true
ROOTPOD
)"
for ns in "$DATA_NS" "$RESTORE_NS"; do
  if printf '%s' "$root_pod" | kube -n "$ns" apply --dry-run=server -f - >/dev/null 2>&1; then
    fail "${ns} admitted a privileged root pod — Pod Security admission is not enforcing"
  else
    pass "${ns} refuses a privileged root pod"
  fi
done

# ...and the securityContexts themselves, printed as evidence rather than
# asserted, so the transcript shows what is actually running.
printf '\n'
kube -n "$DATA_NS" get pods -o custom-columns='POD:.metadata.name,RUN-AS-NON-ROOT:.spec.securityContext.runAsNonRoot,UID:.spec.securityContext.runAsUser,SECCOMP:.spec.securityContext.seccompProfile.type'
printf '\n'

# Anti-affinity, a storage class and resource limits on every StatefulSet — the
# three things the task names that are easy to write and easy to lose in a
# patch.
for sts in minio "$CASSANDRA_STS" "$REDIS_STS" "$OPENSEARCH_STS"; do
  json="$(kube -n "$DATA_NS" get statefulset "$sts" -o json)"
  replicas="$(kube -n "$DATA_NS" get statefulset "$sts" -o jsonpath='{.spec.replicas}')"
  if grep -q 'podAntiAffinity' <<<"$json"; then
    pass "statefulset/${sts} declares pod anti-affinity"
  elif [[ ${replicas:-0} -le 1 ]]; then
    # MinIO runs a single replica on purpose (base/minio/statefulset.yaml says
    # why), and an anti-affinity rule for one pod spreads nothing. Exempted by
    # REPLICA COUNT rather than by name, so the day it is scaled up the
    # exemption stops applying on its own.
    pass "statefulset/${sts} has one replica — anti-affinity would spread nothing"
  else
    fail "statefulset/${sts} has ${replicas} replicas and no pod anti-affinity"
  fi
  classes="$(kube -n "$DATA_NS" get statefulset "$sts" \
    -o jsonpath='{range .spec.volumeClaimTemplates[*]}{.spec.storageClassName}{" "}{end}')"
  if grep -q "$STORAGE_CLASS" <<<"$classes"; then
    pass "statefulset/${sts} claims ${STORAGE_CLASS} (${classes% })"
  else
    fail "statefulset/${sts} storage class is '${classes}', expected ${STORAGE_CLASS}"
  fi
  # go-template rather than jq or python: neither is guaranteed to exist on a
  # VPS, and kubectl's own templating always is.
  unlimited="$(kube -n "$DATA_NS" get statefulset "$sts" -o go-template='
{{- range .spec.template.spec.containers -}}
{{- if not .resources.limits.memory }}{{ .name }} {{ end -}}
{{- end -}}')"
  if [[ -z $unlimited ]]; then
    pass "statefulset/${sts} sets a memory limit on every container"
  else
    fail "statefulset/${sts} containers with no memory limit: ${unlimited}"
  fi
done

# The PersistentVolumes must not be deleted with their claims.
policies="$(kube -n "$DATA_NS" get pvc -o jsonpath='{range .items[*]}{.spec.storageClassName}{"\n"}{end}' | sort -u)"
if [[ $(kube get storageclass "$STORAGE_CLASS" -o jsonpath='{.reclaimPolicy}') == 'Retain' ]]; then
  pass "${STORAGE_CLASS} retains volumes (PVC classes in use: $(tr '\n' ' ' <<<"$policies"))"
else
  fail "${STORAGE_CLASS} does not retain volumes"
fi
printf '\n'

# ===========================================================================
log '4. PostgreSQL — primary, replica and streaming'
# ===========================================================================
kube -n "$DATA_NS" get cluster "$PG_CLUSTER_NAME" -o wide
printf '\n'
kube -n "$DATA_NS" get pods -l "cnpg.io/cluster=${PG_CLUSTER_NAME}" \
  -L cnpg.io/instanceRole
printf '\n'

instances="$(kube -n "$DATA_NS" get cluster "$PG_CLUSTER_NAME" -o jsonpath='{.status.instances}')"
ready_instances="$(kube -n "$DATA_NS" get cluster "$PG_CLUSTER_NAME" -o jsonpath='{.status.readyInstances}')"
if ((EXPECT_PG_INSTANCES > 1)); then
  pg_shape='primary + streaming replica'
else
  pg_shape='a single primary, no standby (ADR-178)'
fi
if [[ ${ready_instances:-0} == "$EXPECT_PG_INSTANCES" && $ready_instances == "$instances" ]]; then
  pass "PostgreSQL: ${ready_instances}/${instances} instances ready (${pg_shape})"
else
  fail "PostgreSQL: ${ready_instances:-0}/${instances:-?} instances ready, expected ${EXPECT_PG_INSTANCES}"
fi

primary="$(kube -n "$DATA_NS" get pods \
  -l "cnpg.io/cluster=${PG_CLUSTER_NAME},cnpg.io/instanceRole=primary" \
  -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
if [[ -n $primary ]]; then
  pass "primary is ${primary}"
else
  fail 'no pod is labelled as the primary'
fi

if [[ -n $primary ]]; then
  # `pg_stat_replication` on the primary is the only place that knows whether
  # the standby is actually receiving WAL. A replica pod that is Running and a
  # replica that is streaming are different things, and only this tells them
  # apart.
  printf '\n'
  in_pod "$primary" postgres psql -d "$PG_DATABASE" -P pager=off -c \
    "SELECT application_name, state, sync_state,
            sent_lsn, write_lsn, flush_lsn, replay_lsn,
            coalesce(write_lag::text, '-')  AS write_lag,
            coalesce(replay_lag::text, '-') AS replay_lag
     FROM pg_stat_replication;" || true
  streaming="$(in_pod "$primary" postgres psql -d "$PG_DATABASE" -At -c \
    "SELECT count(*) FROM pg_stat_replication WHERE state = 'streaming';" | tr -d '[:space:]')"
  if ((EXPECT_PG_INSTANCES > 1)); then
    if [[ ${streaming:-0} -ge 1 ]]; then
      pass "${streaming} standby streaming from the primary"
    else
      fail 'no standby is in state=streaming'
    fi
  else
    # One instance: there is no standby, and the WAL archive (checked in 10 and
    # 11) is what the recovery point rests on.
    pass "no standby expected in ${JEIGER_ENV} (${streaming:-0} streaming); WAL archiving is checked below"
  fi

  # PostGIS and the other three extensions, plus the collation the schema was
  # created with — the two things a wrong operand image gets wrong silently.
  printf '\n'
  in_pod "$primary" postgres psql -d "$PG_DATABASE" -P pager=off -c \
    "SELECT extname, extversion FROM pg_extension ORDER BY extname;" || true
  extensions="$(in_pod "$primary" postgres psql -d "$PG_DATABASE" -At -c \
    "SELECT count(*) FROM pg_extension WHERE extname IN ('postgis','pgcrypto','citext','pg_trgm');" |
    tr -d '[:space:]')"
  if [[ ${extensions:-0} == 4 ]]; then
    pass 'postgis, pgcrypto, citext and pg_trgm are installed'
  else
    fail "only ${extensions:-0} of the four required extensions are installed"
  fi

  # Least privilege. Asserted rather than assumed, because bootstrap.sql runs
  # once and a cluster restored from an older backup would carry the older
  # matrix.
  printf '\n'
  in_pod "$primary" postgres psql -d "$PG_DATABASE" -P pager=off -c \
    "SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolconnlimit
     FROM pg_roles WHERE rolname LIKE 'jeiger%' ORDER BY rolname;" || true
  privileged="$(in_pod "$primary" postgres psql -d "$PG_DATABASE" -At -c \
    "SELECT count(*) FROM pg_roles
     WHERE rolname LIKE 'jeiger%'
       AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls);" |
    tr -d '[:space:]')"
  if [[ ${privileged:-1} == 0 ]]; then
    pass 'no jeiger_* role is a superuser or can create databases, roles or replication slots'
  else
    fail "${privileged} jeiger_* role(s) carry a privilege they should not"
  fi

  # TLS is mandatory. The `hostnossl … reject` rule is what makes it so, and a
  # plaintext connection has to be refused rather than merely discouraged.
  if in_pod "$primary" postgres psql "postgresql://localhost/${PG_DATABASE}?sslmode=disable" \
    -At -c 'SELECT 1' >/dev/null 2>&1; then
    fail 'a plaintext TCP connection was accepted — pg_hba is not rejecting hostnossl'
  else
    pass 'plaintext TCP connections are rejected (TLS is mandatory)'
  fi
fi
printf '\n'

# ===========================================================================
log '5. the replication-lag metric'
# ===========================================================================
# THE THIRD ACCEPTANCE CRITERION. Scraped live from the instance's own exporter
# rather than read out of documentation, so the metric NAMES below are whatever
# this build of CloudNativePG actually publishes. P40 points Prometheus at the
# same endpoint through a PodMonitor; nothing here depends on P40 existing.
if [[ -n $primary ]]; then
  # Read with `metrics_of` — not with curl inside the pod, and not with a
  # port-forward. The operand image is CloudNativePG's `standard` one, which
  # carries neither curl nor wget (an exec fails with `exec: "curl": executable
  # file not found in $PATH`), and a port-forward needs a background process
  # and a sleep in a script that should be deterministic.
  metrics="$(metrics_of "$primary" 9187)"

  lag_metrics="$(grep -E '^cnpg_pg_(replication|stat_replication)' <<<"$metrics" | head -20 || true)"
  if [[ -n $lag_metrics ]]; then
    pass 'the instance exporter publishes replication metrics:'
    printf '%s\n' "$lag_metrics" | sed 's/^/          /'
  else
    fail 'no replication metric found on :9187/metrics'
    # `|| true`: with no match `grep -c` exits 1, and under pipefail that ended
    # the whole run here, before the backup and the restore (2026-10-12).
    printf '          (%s cnpg_* metrics were present)\n' "$(grep -cE '^cnpg_' <<<"$metrics" || true)"
  fi

  # The exporter's OWN error counter. A collector that cannot run its query
  # publishes `cnpg_errors_total` and no metric at all, which on a dashboard is
  # indistinguishable from a cluster with nothing to report — and is exactly how
  # `REVOKE ALL ON DATABASE ... FROM PUBLIC` in the bootstrap SQL silently took
  # every replication metric away until this check found it. The fix is in
  # base/postgres/bootstrap.sql; this is what keeps it fixed.
  collector_errors="$(grep -c '^cnpg_errors_total' <<<"$metrics" || true)"
  if [[ ${collector_errors:-0} -eq 0 ]]; then
    pass 'the exporter reports no failing collectors'
  else
    fail "the exporter reports ${collector_errors} failing collector(s):"
    grep '^cnpg_errors_total' <<<"$metrics" | cut -c1-160 | sed 's/^/          /'
  fi

  # The one with a number in it, named explicitly, because "a metric exists" and
  # "the lag is visible" are different claims.
  lag_value="$(grep -E '^cnpg_pg_replication_lag ' <<<"$metrics" | awk '{print $2}' | head -1 || true)"
  if [[ -n $lag_value ]]; then
    pass "cnpg_pg_replication_lag = ${lag_value} seconds"
  else
    # Older and newer builds name it differently; report what is there rather
    # than failing on a name.
    alt="$(grep -E '^cnpg_pg_replication_[a-z_]*lag' <<<"$metrics" | head -3 || true)"
    if [[ -n $alt ]]; then
      pass "replication lag is exported under: $(awk '{print $1}' <<<"$alt" | tr '\n' ' ')"
    else
      fail 'no replication-lag metric with a value'
    fi
  fi
fi
printf '\n'

# ===========================================================================
log '6. object storage'
# ===========================================================================
minio_pod="$(kube -n "$DATA_NS" get pods -l app.kubernetes.io/name=minio \
  -o jsonpath='{.items[0].metadata.name}')"
kube -n "$DATA_NS" logs job/minio-provision --tail=40 2>/dev/null |
  sed 's/^/    /' || warn 'the minio-provision Job log is gone (ttlSecondsAfterFinished)'
printf '\n'

# Versioning on the backup bucket is what PDD §16 asks for by name, and what a
# lifecycle rule then bounds. Read from the server, not from the Job's log.
root_user="$(secret_value minio-root MINIO_ROOT_USER)"
root_password="$(secret_value minio-root MINIO_ROOT_PASSWORD)"
# `MC_CONFIG_DIR` under /tmp: the MinIO container's root filesystem is
# read-only, and without a writable config directory `mc` refuses every command
# ("Unable to save new mc config. mkdir /.mc: read-only file system") — which
# this function's `2>/dev/null` turned into "versioning is 'unknown'" on the
# first production run (2026-10-12). The rehearsal's image had a writable $HOME.
mc_run() {
  kube -n "$DATA_NS" exec "$minio_pod" -- env \
    MC_CONFIG_DIR=/tmp/.mc \
    MC_HOST_v="http://${root_user}:${root_password}@127.0.0.1:9000" \
    mc "$@" 2>/dev/null
}
for bucket in pg-backups media-private media-public; do
  versioning="$(mc_run version info "v/${bucket}" | tr -d '\r' || true)"
  if grep -qi 'enabled' <<<"$versioning"; then
    pass "bucket ${bucket}: versioning enabled"
  else
    fail "bucket ${bucket}: versioning is '${versioning:-unknown}'"
  fi
done
printf '\n'
mc_run ilm rule ls v/pg-backups | sed 's/^/    /' || true
printf '\n'

# ===========================================================================
log '7. Cassandra'
# ===========================================================================
cassandra_pod="${CASSANDRA_STS}-0"
in_pod "$cassandra_pod" cassandra nodetool status || true
printf '\n'
up_normal="$(in_pod "$cassandra_pod" cassandra nodetool status | grep -cE '^UN' || true)"
if [[ ${up_normal:-0} -ge $EXPECT_CASSANDRA_NODES ]]; then
  pass "${up_normal} node(s) Up/Normal"
else
  fail "${up_normal:-0} node(s) Up/Normal, expected ${EXPECT_CASSANDRA_NODES}"
fi

# PasswordAuthenticator is on. Asserted by being REFUSED without a credential:
# a `grep` of cassandra.yaml would prove what the file says, not what the node
# is enforcing.
if in_pod "$cassandra_pod" cassandra cqlsh -e 'SELECT release_version FROM system.local;' >/dev/null 2>&1; then
  fail 'cqlsh connected with no credentials — PasswordAuthenticator is not in force'
else
  pass 'unauthenticated CQL is refused'
fi

api_password="$(secret_value cassandra-credentials API_PASSWORD)"
if in_pod "$cassandra_pod" cassandra cqlsh -u jeiger_api -p "$api_password" \
  -e 'SELECT release_version FROM system.local;' >/dev/null 2>&1; then
  pass 'jeiger_api authenticates'
else
  fail 'jeiger_api cannot authenticate'
fi

# CassandraAuthorizer is on, and the grants are the ones the local stack has.
# `jeiger_api` deliberately has no DROP on jeiger_analytics — the roll-up tables
# belong to the worker — so a DROP that succeeds means authorisation is off.
if in_pod "$cassandra_pod" cassandra cqlsh -u jeiger_api -p "$api_password" \
  -e 'DROP TABLE IF EXISTS jeiger_analytics.should_not_exist;' >/dev/null 2>&1; then
  fail 'jeiger_api was allowed to DROP in jeiger_analytics — CassandraAuthorizer is not enforcing'
else
  pass 'jeiger_api is refused DROP on jeiger_analytics (authorizer enforcing)'
fi

printf '\n'
superuser_password="$(secret_value cassandra-credentials SUPERUSER_PASSWORD)"
in_pod "$cassandra_pod" cassandra cqlsh -u cassandra -p "$superuser_password" -e "
  SELECT keyspace_name, replication FROM system_schema.keyspaces
  WHERE keyspace_name IN ('system_auth','jeiger_core','jeiger_social','jeiger_game','jeiger_analytics');" || true
rf_ok="$(in_pod "$cassandra_pod" cassandra cqlsh -u cassandra -p "$superuser_password" -e "
  SELECT keyspace_name, replication FROM system_schema.keyspaces
  WHERE keyspace_name IN ('system_auth','jeiger_core','jeiger_social','jeiger_game','jeiger_analytics');" |
  grep -c "'dc1': '${EXPECT_CASSANDRA_RF}'" || true)"
if [[ ${rf_ok:-0} -ge 5 ]]; then
  pass "${rf_ok} keyspaces at NetworkTopologyStrategy dc1:${EXPECT_CASSANDRA_RF}"
else
  fail "${rf_ok:-0} keyspaces at dc1:${EXPECT_CASSANDRA_RF}, expected 5"
fi

# The default superuser password must not still be the published one.
if in_pod "$cassandra_pod" cassandra cqlsh -u cassandra -p cassandra \
  -e 'SELECT release_version FROM system.local;' >/dev/null 2>&1; then
  fail 'the cassandra superuser still accepts the default password'
else
  pass 'the default cassandra/cassandra credential is gone'
fi
printf '\n'

# ===========================================================================
log '8. Redis, Sentinel and the master router'
# ===========================================================================
redis_password="$(secret_value redis-credentials REDIS_PASSWORD)"
redis_cli() {
  local pod="$1" container="$2"
  shift 2
  kube -n "$DATA_NS" exec "$pod" -c "$container" -- env REDISCLI_AUTH="$redis_password" \
    redis-cli "$@" 2>/dev/null
}

# requirepass is in force.
unauth="$(kube -n "$DATA_NS" exec "${REDIS_STS}-0" -c redis -- redis-cli -h 127.0.0.1 get anything 2>&1 || true)"
if grep -qi 'NOAUTH' <<<"$unauth"; then
  pass "unauthenticated commands are refused (${unauth%%$'\n'*})"
else
  fail "an unauthenticated GET was not refused: ${unauth}"
fi

if ((EXPECT_REDIS_SENTINEL)); then
  printf '\n'
  redis_cli "${REDIS_STS}-0" sentinel -p 26379 sentinel master jeiger |
    paste - - | grep -E 'name|ip|port|flags|num-slaves|num-other-sentinels|quorum' |
    sed 's/^/    /' || true
  printf '\n'

  sentinel_master="$(redis_cli "${REDIS_STS}-0" sentinel -p 26379 \
    sentinel get-master-addr-by-name jeiger | head -1 | tr -d '[:space:]')"
  if [[ -n $sentinel_master ]]; then
    pass "Sentinel's master is ${sentinel_master}"
  else
    fail 'Sentinel does not know a master'
  fi

  sentinels="$(redis_cli "${REDIS_STS}-0" sentinel -p 26379 sentinel master jeiger |
    grep -A1 'num-other-sentinels' | tail -1 | tr -d '[:space:]')"
  if [[ ${sentinels:-0} -ge 2 ]]; then
    pass "the quorum sees ${sentinels} other Sentinels (3 in total)"
  else
    fail "the quorum sees only ${sentinels:-0} other Sentinels — a failover needs a majority"
  fi
else
  # One Redis and no Sentinel (ADR-178): redis-0 is the master by construction,
  # and the checks below prove the `redis` Service reaches exactly it.
  printf '\n'
  sentinel_master="${REDIS_STS}-0"
  pass "${JEIGER_ENV} runs one Redis with no Sentinel; the master is ${sentinel_master}"
fi

# THE ROUTER IS THE POINT. HAProxy must reach the node Sentinel calls the
# master — not merely "a Redis". This asks the Service, from a pod, what role it
# reached. With one Redis (prod since ADR-178) the `redis` Service selects the
# node directly, and the same three checks prove it reaches redis-0.
haproxy_role="$(kube -n "$DATA_NS" exec "${REDIS_STS}-0" -c redis -- env REDISCLI_AUTH="$redis_password" \
  redis-cli -h redis -p 6379 info replication 2>/dev/null | tr -d '\r' | sed -n 's/^role://p')"
if [[ $haproxy_role == 'master' ]]; then
  pass 'the `redis` Service reaches a node whose role is master'
else
  fail "the \`redis\` Service reached a node with role '${haproxy_role:-none}'"
fi

# ...and it must be THE master, not just any node that thinks it is one.
service_runid="$(kube -n "$DATA_NS" exec "${REDIS_STS}-0" -c redis -- env REDISCLI_AUTH="$redis_password" \
  redis-cli -h redis -p 6379 info server 2>/dev/null | tr -d '\r' | sed -n 's/^run_id://p')"
master_host="${sentinel_master%%.*}"
if [[ -n $master_host ]]; then
  direct_runid="$(redis_cli "$master_host" redis -h 127.0.0.1 info server |
    tr -d '\r' | sed -n 's/^run_id://p' 2>/dev/null || true)"
  if [[ -n $service_runid && $service_runid == "$direct_runid" ]]; then
    pass "the \`redis\` Service and Sentinel agree on the same instance (${service_runid:0:12}…)"
  else
    fail "the Service reached run_id ${service_runid:0:12}… but Sentinel's master is ${master_host} (${direct_runid:0:12}…)"
  fi
fi

# A real write through the Service, which is what the platform does.
if kube -n "$DATA_NS" exec "${REDIS_STS}-0" -c redis -- env REDISCLI_AUTH="$redis_password" \
  redis-cli -h redis -p 6379 set jeiger:verify "$(date -u +%s)" >/dev/null 2>&1; then
  pass 'a write through the `redis` Service succeeds'
  kube -n "$DATA_NS" exec "${REDIS_STS}-0" -c redis -- env REDISCLI_AUTH="$redis_password" \
    redis-cli -h redis -p 6379 del jeiger:verify >/dev/null 2>&1 || true
else
  fail 'a write through the `redis` Service failed'
fi

replicas_connected="$(redis_cli "$master_host" redis -h 127.0.0.1 info replication |
  tr -d '\r' | sed -n 's/^connected_slaves://p' 2>/dev/null || true)"
expected_replicas=$((EXPECT_REDIS_NODES - 1))
# At least the expected number with Sentinel; exactly none with one node, where
# a connected replica would be something replicating from production unseen.
if { ((EXPECT_REDIS_SENTINEL)) && [[ ${replicas_connected:-0} -ge $expected_replicas ]]; } ||
  { ((!EXPECT_REDIS_SENTINEL)) && [[ ${replicas_connected:-0} == 0 ]]; }; then
  pass "the master has ${replicas_connected:-0} connected replicas"
else
  fail "the master has ${replicas_connected:-0} connected replicas, expected ${expected_replicas}"
fi
printf '\n'

# ===========================================================================
log '9. OpenSearch'
# ===========================================================================
os_pod="${OPENSEARCH_STS}-0"
os_admin="$(secret_value opensearch-credentials ADMIN_PASSWORD)"
os_api="$(secret_value opensearch-credentials API_PASSWORD)"

os_curl() {
  local user="$1" password="$2" path="$3"
  kube -n "$DATA_NS" exec "$os_pod" -c opensearch -- curl -sS --max-time 15 \
    --cacert /usr/share/opensearch/config/certs/ca.crt \
    -u "${user}:${password}" "https://localhost:9200${path}" 2>/dev/null
}

health="$(os_curl admin "$os_admin" '/_cluster/health?pretty')"
printf '%s\n' "$health" | sed 's/^/    /'
printf '\n'
status="$(sed -n 's/.*"status" *: *"\([a-z]*\)".*/\1/p' <<<"$health" | head -1)"
nodes="$(sed -n 's/.*"number_of_nodes" *: *\([0-9]*\).*/\1/p' <<<"$health" | head -1)"
if ((EXPECT_OPENSEARCH_NODES > 1)); then
  if [[ $status == 'green' || $status == 'yellow' ]] && [[ ${nodes:-0} == "$EXPECT_OPENSEARCH_NODES" ]]; then
    # Yellow is correct on an empty cluster with no indexes: there is nothing to
    # replicate. What matters is that all three nodes have joined.
    pass "cluster is ${status} with ${nodes} nodes"
  else
    fail "cluster is '${status:-unknown}' with ${nodes:-0} nodes, expected ${EXPECT_OPENSEARCH_NODES}"
  fi
else
  # One node (ADR-178): a replica shard can never be placed, so yellow is not
  # "nothing to replicate yet" but an index that will stay yellow for ever.
  # `cluster.default_number_of_replicas: 0` (values/opensearch.prod.values.yaml)
  # is what makes green possible; a yellow index names what ignored it.
  if [[ $status == 'green' && ${nodes:-0} == 1 ]]; then
    pass 'cluster is green with 1 node'
  else
    fail "cluster is '${status:-unknown}' with ${nodes:-0} node(s), expected green with 1"
    os_curl admin "$os_admin" '/_cat/indices?health=yellow&h=index,rep,health' | sed 's/^/    /' || true
  fi
  default_replicas="$(os_curl admin "$os_admin" \
    '/_cluster/settings?include_defaults=true&flat_settings=true' |
    sed -n 's/.*"cluster.default_number_of_replicas" *: *"\([0-9]*\)".*/\1/p' | head -1)"
  if [[ $default_replicas == '0' ]]; then
    pass 'cluster.default_number_of_replicas is 0'
  else
    fail "cluster.default_number_of_replicas is '${default_replicas:-unset}', expected 0 on one node"
  fi
fi

# The security plugin is enforcing: no credential, no answer.
anon="$(kube -n "$DATA_NS" exec "$os_pod" -c opensearch -- curl -sS --max-time 15 \
  --cacert /usr/share/opensearch/config/certs/ca.crt \
  -o /dev/null -w '%{http_code}' https://localhost:9200/_cluster/health 2>/dev/null || true)"
if [[ $anon == '401' ]]; then
  pass 'an anonymous request is refused (401)'
else
  fail "an anonymous request returned ${anon}, expected 401"
fi

# TLS IS THIS CLUSTER'S OWN CA, NOT THE PUBLISHED DEMO KEY PAIR.
#
# Not established by parsing the certificate: the OpenSearch image carries no
# `openssl`, and the plugin's own `/_plugins/_security/api/ssl/certs` endpoint
# answers FORBIDDEN to a basic-auth admin because it requires the admin
# *certificate*. Two checks that need nothing installed prove it between them:
#
#   1. every request above used `--cacert certs/ca.crt` against
#      `https://localhost:9200` and got an answer — curl verifies the chain, so
#      that already means the served certificate is signed by that CA;
#   2. that CA file is the one cert-manager wrote, compared byte for byte with
#      the `opensearch-ca` Secret. Without this second half, a node serving the
#      demo certificate with the demo root mounted as `ca.crt` would pass the
#      first.
pod_ca="$(kube -n "$DATA_NS" exec "$os_pod" -c opensearch -- \
  cat /usr/share/opensearch/config/certs/ca.crt 2>/dev/null | tr -d '\r' || true)"
secret_ca="$(kube -n "$DATA_NS" get secret opensearch-ca \
  -o jsonpath='{.data.ca\.crt}' | base64 -d | tr -d '\r')"
if [[ -n $pod_ca && $pod_ca == "$secret_ca" ]]; then
  pass 'the node trusts exactly the cert-manager CA from the opensearch-ca Secret'
else
  fail 'the CA mounted in the node is not the one cert-manager issued'
fi

# And the demo material is not merely unused — it is absent. The image's install
# script writes `esnode.pem` and `kirk.pem` into the config directory when it
# runs; `DISABLE_INSTALL_DEMO_CONFIG` is what stops it, and this is what says so.
demo="$(kube -n "$DATA_NS" exec "$os_pod" -c opensearch -- sh -c \
  'ls /usr/share/opensearch/config/esnode.pem /usr/share/opensearch/config/kirk.pem 2>/dev/null || true' \
  2>/dev/null || true)"
if [[ -z $demo ]]; then
  pass 'the demo certificates were never installed'
else
  fail "the demo certificates are present: ${demo}"
fi

if [[ -n "$(os_curl jeiger_api "$os_api" '/_cluster/health' | grep -o '"status"' || true)" ]]; then
  pass 'jeiger_api authenticates'
else
  fail 'jeiger_api cannot authenticate'
fi
printf '\n'

if ((QUICK)); then
  printf '%s--quick: skipping the backup and the restore.%s\n\n' "$C_YELLOW" "$C_OFF"
else
  # =========================================================================
  log '10. a backup, taken now'
  # =========================================================================
  # THE SECOND ACCEPTANCE CRITERION, first half. This is the same object the
  # nightly ScheduledBackup creates — `method: plugin` against the same
  # ObjectStore — so proving it here proves the schedule.
  kube -n "$DATA_NS" get scheduledbackup -o wide
  printf '\n'
  if "${DATA_DIR}/04-backup-now.sh" "$JEIGER_ENV"; then
    pass 'an on-demand base backup completed'
  else
    fail 'the on-demand base backup did not complete'
  fi
  printf '\n'
  kube -n "$DATA_NS" get backups -o custom-columns=\
'NAME:.metadata.name,PHASE:.status.phase,METHOD:.spec.method,STOPPED:.status.stoppedAt'
  printf '\n'
  log '    what is in the archive'
  mc_run ls --recursive v/pg-backups | tail -20 | sed 's/^/    /' || true
  # `|| true`: a failed `mc` under pipefail ended the whole run here, before
  # the restore (2026-10-12); an unreadable bucket is the FAIL below instead.
  archived="$(mc_run ls --recursive v/pg-backups | wc -l | tr -d ' ' || true)"
  if [[ ${archived:-0} -gt 0 ]]; then
    pass "${archived} objects in the backup bucket"
  else
    fail 'the backup bucket is empty'
  fi

  # WAL archiving, separately from the base backup: they fail independently and
  # a base backup with no WAL behind it restores to exactly one moment.
  if [[ -n $primary ]]; then
    printf '\n'
    in_pod "$primary" postgres psql -At -c \
      "SELECT 'archived_count=' || archived_count || ' failed_count=' || failed_count ||
              ' last_archived_wal=' || coalesce(last_archived_wal,'none') ||
              ' last_failed_wal='  || coalesce(last_failed_wal,'none')
       FROM pg_stat_archiver;" | sed 's/^/    /' || true
    failed_wal="$(in_pod "$primary" postgres psql -At -c \
      'SELECT failed_count FROM pg_stat_archiver;' | tr -d '[:space:]')"
    archived_wal="$(in_pod "$primary" postgres psql -At -c \
      'SELECT archived_count FROM pg_stat_archiver;' | tr -d '[:space:]')"
    if [[ ${archived_wal:-0} -gt 0 ]]; then
      pass "WAL archiving is working (${archived_wal} segments, ${failed_wal:-0} failures)"
    else
      fail 'no WAL segment has been archived'
    fi
  fi
  printf '\n'

  # =========================================================================
  log '11. restore-verify — the backup, restored, with row counts'
  # =========================================================================
  # THE SECOND ACCEPTANCE CRITERION, second half. The CronJob is triggered
  # rather than waited for, so this runs the same code the 04:00 schedule does.
  kube -n "$RESTORE_NS" get cronjob -o wide
  printf '\n'
  run_name="verify-$(date -u +%H%M%S)"
  kube -n "$RESTORE_NS" delete job -l app.kubernetes.io/name=backup-verify \
    --ignore-not-found --wait=true >/dev/null 2>&1 || true
  kube -n "$RESTORE_NS" create job "$run_name" --from=cronjob/backup-verify >/dev/null
  log "    triggered ${run_name}; following its log"
  printf '\n'

  # Follow rather than wait-then-print: a restore takes minutes and a silent
  # terminal is indistinguishable from a hung one.
  kube -n "$RESTORE_NS" wait --for=condition=Ready "pod" \
    -l "job-name=${run_name}" --timeout=120s >/dev/null 2>&1 || true
  kube -n "$RESTORE_NS" logs -f "job/${run_name}" --tail=-1 2>&1 | sed 's/^/    /' || true

  if kube -n "$RESTORE_NS" wait --for=condition=Complete "job/${run_name}" --timeout=60s >/dev/null 2>&1; then
    pass 'restore-verify completed: the latest backup restores and its row counts are above'
  else
    fail 'restore-verify did not complete'
    kube -n "$RESTORE_NS" describe "job/${run_name}" 2>&1 | tail -30 | sed 's/^/          /' >&2 || true
  fi

  # The namespace must be empty again. A restored cluster left behind holds a
  # copy of production data and a PVC, and the next run fails on the name.
  printf '\n'
  leftovers="$(kube -n "$RESTORE_NS" get cluster,pvc -o name 2>/dev/null || true)"
  if [[ -z $leftovers ]]; then
    pass "${RESTORE_NS} is empty again"
  else
    fail "${RESTORE_NS} still holds:"
    printf '%s\n' "$leftovers" | sed 's/^/          /'
  fi
  printf '\n'
fi

# ===========================================================================
log '12. the metrics exporters (P40 · PDD §17)'
# ===========================================================================
# Each exporter is scraped ONCE, here, from inside the cluster — and the check is
# not "the pod is Ready" but "the endpoint serves the metric family the dashboards
# name". Those are different questions, and the gap between them is the failure
# this whole section exists to catch: a jmx-exporter that cannot reach JMX still
# serves /metrics, an elasticsearch_exporter with a wrong password still returns
# 200, and a Grafana panel drawing nothing looks exactly like a quiet platform.
#
# `infra/observability` owns the ServiceMonitors that scrape these continuously.
# This is the data layer's own assertion that there is something there to scrape,
# so a store deployed without an observability stack still fails loudly rather
# than silently.
#
# Read with `metrics_of`, for the reason section 5 gives about CloudNativePG: the
# exporter images carry no curl and no wget, so an exec fails with `executable
# file not found`, and a port-forward needs a background process in a script
# that should be deterministic.

# scrape_exporter <pod> <port> <expected-metric-prefix> <label>
scrape_exporter() {
  local pod="$1" port="$2" prefix="$3" label="$4" body families
  body="$(metrics_of "$pod" "$port")"

  if [[ -z $body ]]; then
    fail "${label}: nothing answered on ${pod}:${port}/metrics"
    return 1
  fi

  families="$(grep -c "^${prefix}" <<<"$body" || true)"
  if ((families > 0)); then
    pass "${label}: ${families} ${prefix}* series on ${pod}:${port}"
    grep -E "^${prefix}" <<<"$body" | head -3 | sed 's/^/          /'
  else
    fail "${label}: ${pod}:${port} answered but published no ${prefix}* series"
    # What DID it publish? An exporter that reached its store and failed to read
    # it says so in its own metrics, and that is the useful half of the message.
    grep -E '^(jmx_scrape_error|redis_up|elasticsearch_clusterinfo_up|elasticsearch_exporter_build_info)' \
      <<<"$body" | head -5 | sed 's/^/          /' >&2 || true
    return 1
  fi
}

# --- Cassandra: the jmx-exporter sidecar -----------------------------------
# `cassandra_` and not `jmx_`: the exporter always publishes its own
# `jmx_scrape_error` and `jmx_scrape_duration_seconds`, even when the JMX
# connection failed. Asking for a `cassandra_*` family is asking whether it read
# the database.
cassandra_pod="$(kube -n "$DATA_NS" get pods -l app.kubernetes.io/name=cassandra \
  -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
if [[ -n $cassandra_pod ]]; then
  scrape_exporter "$cassandra_pod" "$JMX_EXPORTER_PORT" 'cassandra_compaction' \
    'Cassandra JMX exporter' || true
else
  fail 'no Cassandra pod to scrape'
fi
printf '\n'

# --- Redis: the redis_exporter sidecar -------------------------------------
# `redis_up` specifically. The exporter publishes the whole `redis_*` family with
# zeroes when it cannot authenticate, and `redis_up 0` is the one series that says
# so — so this prints the value rather than only counting the family.
redis_pod="$(kube -n "$DATA_NS" get pods -l app.kubernetes.io/name=redis \
  -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
if [[ -n $redis_pod ]]; then
  redis_metrics="$(metrics_of "$redis_pod" "$REDIS_EXPORTER_PORT")"
  if [[ "$(grep -E '^redis_up ' <<<"$redis_metrics" | awk '{print $2}')" == '1' ]]; then
    pass "Redis exporter: authenticated (redis_up 1) on ${redis_pod}:${REDIS_EXPORTER_PORT}"
    grep -E '^redis_memory_(used|max)_bytes' <<<"$redis_metrics" | sed 's/^/          /'
  else
    fail "Redis exporter: redis_up is not 1 — it is listening and cannot read Redis"
    grep -E '^redis_up ' <<<"$redis_metrics" | sed 's/^/          /' >&2 || true
  fi
else
  fail 'no Redis pod to scrape'
fi
printf '\n'

# --- OpenSearch: the elasticsearch_exporter Deployment ---------------------
# `elasticsearch_cluster_health_status`, which needs `cluster:monitor/*` — so this
# also verifies that the least-privilege `jeiger_metrics` account and its role
# mapping were actually loaded by `securityadmin.sh`.
os_exporter_pod="$(kube -n "$DATA_NS" get pods -l app.kubernetes.io/name=opensearch-exporter \
  -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
if [[ -n $os_exporter_pod ]]; then
  scrape_exporter "$os_exporter_pod" "$OPENSEARCH_EXPORTER_PORT" \
    'elasticsearch_cluster_health_status' 'OpenSearch exporter' || true
else
  fail 'no OpenSearch exporter pod to scrape'
fi
printf '\n'

# --- PostgreSQL has no exporter -------------------------------------------
# Section 5 already scrapes :9187 and prints the replication lag. What is asserted
# here is the one thing P40 depends on and section 5 does not check: that the
# instance pod DECLARES a container port named `metrics`. The PodMonitor selects
# by port NAME, so a CloudNativePG release that renamed it would leave a target
# that is never scraped, with no error anywhere.
pg_pod="$(kube -n "$DATA_NS" get pods -l "cnpg.io/cluster=${PG_CLUSTER_NAME}" \
  -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)"
if [[ -n $pg_pod ]]; then
  pg_ports="$(kube -n "$DATA_NS" get pod "$pg_pod" \
    -o jsonpath='{range .spec.containers[*].ports[*]}{.name}={.containerPort} {end}' 2>/dev/null || true)"
  if grep -q "metrics=${POSTGRES_METRICS_PORT}" <<<"$pg_ports"; then
    pass "PostgreSQL declares the port the PodMonitor selects (${pg_ports})"
  else
    fail "PostgreSQL has no container port named 'metrics' on ${POSTGRES_METRICS_PORT}: ${pg_ports}"
    printf '          infra/observability/manifests/10-scrape-stores.yaml.tmpl selects by\n' >&2
    printf '          port NAME, so this would be a target that is never scraped.\n' >&2
  fi
else
  fail 'no PostgreSQL pod to inspect'
fi
printf '\n'
# ===========================================================================
printf '%s\n' '--------------------------------------------------------------'
printf 'PASS %d   FAIL %d\n' "$PASS" "$FAIL"
printf '%s\n\n' '--------------------------------------------------------------'
((FAIL == 0)) || exit 1
