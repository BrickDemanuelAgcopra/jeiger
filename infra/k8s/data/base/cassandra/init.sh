#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Cassandra bootstrap for the cluster, run once per deploy from the cassandra
# image (that is where cqlsh lives). Idempotent: safe against a live ring.
#
#   1. wait for a node to answer CQL *with authentication*
#   2. move the bootstrap 'cassandra' superuser off its documented default
#      password — with PasswordAuthenticator on, cassandra/cassandra is a
#      published credential and it is the only superuser in the cluster
#   3. apply roles-keyspaces.cql with the role passwords substituted in
#      (cqlsh has no variable binding)
#   4. prove every non-superuser role can actually log in
#
# This is infra/local/cassandra/init.sh with one difference: it waits for every
# node (CASSANDRA_EXPECTED_NODES: three in staging, one in production since
# ADR-178) to be up before it touches system_auth. Altering a keyspace's
# replication while nodes are still joining leaves replicas the new factor
# expects on nodes that do not have them yet, and the repair that fixes it is
# the one nobody runs because nothing looked wrong.
#
# The replication factor is CASSANDRA_REPLICATION_FACTOR (3 by default; 1 in
# production), substituted into roles-keyspaces.cql's __REPLICATION_FACTOR__.
# ---------------------------------------------------------------------------
set -euo pipefail

host="${CASSANDRA_HOST:-cassandra}"
port="${CASSANDRA_PORT:-9042}"
expected_nodes="${CASSANDRA_EXPECTED_NODES:-3}"
replication_factor="${CASSANDRA_REPLICATION_FACTOR:-3}"

# A factor above the node count is a keyspace no LOCAL_QUORUM write can
# satisfy, and Cassandra creates it without complaint — so refuse it here.
case "$expected_nodes$replication_factor" in
  *[!0-9]*)
    echo "jeiger-init: CASSANDRA_EXPECTED_NODES='${expected_nodes}' and CASSANDRA_REPLICATION_FACTOR='${replication_factor}' must be whole numbers" >&2
    exit 1
    ;;
esac
if [ "$replication_factor" -lt 1 ] || [ "$replication_factor" -gt "$expected_nodes" ]; then
  echo "jeiger-init: replication factor ${replication_factor} does not fit ${expected_nodes} node(s)" >&2
  exit 1
fi

for var in CASSANDRA_SUPERUSER_PASSWORD CASSANDRA_API_PASSWORD CASSANDRA_WORKER_PASSWORD \
  CASSANDRA_INDEXER_PASSWORD CASSANDRA_GAME_PASSWORD; do
  if [ -z "${!var:-}" ]; then
    echo "jeiger-init: $var is not set — refusing to create a role without a password" >&2
    exit 1
  fi
done

try_login() {
  cqlsh "$host" "$port" -u "$1" -p "$2" -e 'SELECT release_version FROM system.local;' >/dev/null 2>&1
}

# The node answers the storage port well before the auth tables are queryable,
# so the readiness check is a real authenticated round-trip, not a port probe.
admin_password=''
for attempt in $(seq 1 120); do
  if try_login cassandra "$CASSANDRA_SUPERUSER_PASSWORD"; then
    admin_password="$CASSANDRA_SUPERUSER_PASSWORD"
    break
  fi
  if try_login cassandra cassandra; then
    admin_password='cassandra'
    break
  fi
  echo "jeiger-init: waiting for cassandra auth ($attempt/120)"
  sleep 5
done

if [ -z "$admin_password" ]; then
  echo 'jeiger-init: cassandra did not accept the bootstrap superuser in 600s' >&2
  exit 1
fi

# Every node, before any replication change. `system.peers` holds the others, so
# the count is peers + this node.
echo "jeiger-init: waiting for ${expected_nodes} nodes to be visible"
for attempt in $(seq 1 120); do
  peers="$(cqlsh "$host" "$port" -u cassandra -p "$admin_password" \
    -e 'SELECT peer FROM system.peers;' 2>/dev/null | grep -cE '^ *[0-9a-fA-F:.]+ *$' || true)"
  total=$((peers + 1))
  if [ "$total" -ge "$expected_nodes" ]; then
    echo "jeiger-init: ${total} nodes visible"
    break
  fi
  echo "jeiger-init: ${total}/${expected_nodes} nodes visible ($attempt/120)"
  sleep 5
  if [ "$attempt" -eq 120 ]; then
    echo "jeiger-init: only ${total} of ${expected_nodes} nodes joined in 600s — refusing to set RF=${replication_factor}" >&2
    exit 1
  fi
done

if [ "$admin_password" = 'cassandra' ]; then
  echo 'jeiger-init: rotating the default cassandra superuser password'
  cqlsh "$host" "$port" -u cassandra -p cassandra \
    -e "ALTER ROLE cassandra WITH PASSWORD = '${CASSANDRA_SUPERUSER_PASSWORD}';"
  admin_password="$CASSANDRA_SUPERUSER_PASSWORD"

  # Cassandra caches credentials for credentials_validity (2s by default), so
  # the new password is not honoured on the very next connection. Wait for the
  # cache to turn over instead of guessing at a sleep.
  rotated=''
  for attempt in $(seq 1 20); do
    if try_login cassandra "$admin_password"; then
      rotated=1
      break
    fi
    sleep 2
  done
  if [ -z "$rotated" ]; then
    echo 'jeiger-init: the rotated superuser password never became active' >&2
    exit 1
  fi
fi

echo 'jeiger-init: applying roles-keyspaces.cql'
sed -e "s|__REPLICATION_FACTOR__|${replication_factor}|g" \
  -e "s|__API_PASSWORD__|${CASSANDRA_API_PASSWORD}|g" \
  -e "s|__WORKER_PASSWORD__|${CASSANDRA_WORKER_PASSWORD}|g" \
  -e "s|__INDEXER_PASSWORD__|${CASSANDRA_INDEXER_PASSWORD}|g" \
  -e "s|__GAME_PASSWORD__|${CASSANDRA_GAME_PASSWORD}|g" \
  /opt/jeiger/cql/roles-keyspaces.cql |
  cqlsh "$host" "$port" -u cassandra -p "$admin_password"

echo 'jeiger-init: verifying every non-superuser role can log in'
for role in api worker indexer game; do
  var="CASSANDRA_$(echo "$role" | tr '[:lower:]' '[:upper:]')_PASSWORD"
  if ! try_login "jeiger_$role" "${!var}"; then
    # The role predates this run with a different password. CREATE ... IF NOT
    # EXISTS left it alone, so converge it here — by now Cassandra's 5s
    # minimum interval between password changes has long passed.
    echo "jeiger-init:   jeiger_$role password differs from the Secret — updating"
    cqlsh "$host" "$port" -u cassandra -p "$admin_password" \
      -e "ALTER ROLE jeiger_$role WITH PASSWORD = '${!var}';"
    for attempt in $(seq 1 10); do
      try_login "jeiger_$role" "${!var}" && break
      sleep 2
    done
  fi
  try_login "jeiger_$role" "${!var}"
  echo "jeiger-init:   jeiger_$role ok"
done

# The replication factor is what the nodes are for. Printed so the Job's log
# answers "is this really the RF it should be?" without anybody opening cqlsh — and so a
# keyspace created against a datacenter name that does not exist is visible
# here rather than at the first LOCAL_QUORUM write.
echo
echo 'jeiger-init: keyspace replication'
cqlsh "$host" "$port" -u cassandra -p "$admin_password" -e "
  SELECT keyspace_name, replication FROM system_schema.keyspaces
  WHERE keyspace_name IN ('system_auth','system_distributed','system_traces',
                          'jeiger_core','jeiger_social','jeiger_game','jeiger_analytics');"

echo "jeiger-init: cassandra ready — keyspaces jeiger_core, jeiger_social, jeiger_game, jeiger_analytics at RF=${replication_factor}"
