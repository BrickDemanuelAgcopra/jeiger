#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# One-shot Cassandra bootstrap, run by `pnpm infra:up` from the cassandra image
# (that is where cqlsh lives). Idempotent: safe to run against a live cluster.
#
#   1. wait for the node to answer CQL
#   2. move the bootstrap 'cassandra' superuser off its documented default
#      password — with PasswordAuthenticator on, cassandra/cassandra is a
#      published credential and it is the only superuser on the node
#   3. apply infra/local/init/cassandra/*.cql with the role passwords
#      substituted in (cqlsh has no variable binding)
# ---------------------------------------------------------------------------
set -euo pipefail

host="${CASSANDRA_HOST:-cassandra}"
port="${CASSANDRA_PORT:-9042}"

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
for attempt in $(seq 1 60); do
  if try_login cassandra "$CASSANDRA_SUPERUSER_PASSWORD"; then
    admin_password="$CASSANDRA_SUPERUSER_PASSWORD"
    break
  fi
  if try_login cassandra cassandra; then
    admin_password='cassandra'
    break
  fi
  echo "jeiger-init: waiting for cassandra auth ($attempt/60)"
  sleep 5
done

if [ -z "$admin_password" ]; then
  echo "jeiger-init: cassandra did not accept the bootstrap superuser in 300s" >&2
  exit 1
fi

if [ "$admin_password" = 'cassandra' ]; then
  echo "jeiger-init: rotating the default cassandra superuser password"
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
    echo "jeiger-init: the rotated superuser password never became active" >&2
    exit 1
  fi
fi

for file in /opt/jeiger/cql/*.cql; do
  echo "jeiger-init: applying $(basename "$file")"
  sed -e "s|__API_PASSWORD__|${CASSANDRA_API_PASSWORD}|g" \
      -e "s|__WORKER_PASSWORD__|${CASSANDRA_WORKER_PASSWORD}|g" \
      -e "s|__INDEXER_PASSWORD__|${CASSANDRA_INDEXER_PASSWORD}|g" \
      -e "s|__GAME_PASSWORD__|${CASSANDRA_GAME_PASSWORD}|g" \
      "$file" \
    | cqlsh "$host" "$port" -u cassandra -p "$admin_password"
done

echo "jeiger-init: verifying every non-superuser role can log in"
for role in api worker indexer game; do
  var="CASSANDRA_$(echo "$role" | tr '[:lower:]' '[:upper:]')_PASSWORD"
  if ! try_login "jeiger_$role" "${!var}"; then
    # The role predates this run with a different password. CREATE ... IF NOT
    # EXISTS left it alone, so converge it here — by now Cassandra's 5s
    # minimum interval between password changes has long passed.
    echo "jeiger-init:   jeiger_$role password differs from .env — updating"
    alter="ALTER ROLE jeiger_$role WITH PASSWORD = '${!var}';"
    cqlsh "$host" "$port" -u cassandra -p "$admin_password" -e "$alter"
    for attempt in $(seq 1 10); do
      try_login "jeiger_$role" "${!var}" && break
      sleep 2
    done
  fi
  try_login "jeiger_$role" "${!var}"
  echo "jeiger-init:   jeiger_$role ok"
done

echo "jeiger-init: cassandra ready — keyspaces jeiger_core, jeiger_social, jeiger_game, jeiger_analytics"
