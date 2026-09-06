#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Wrapper around the official cassandra entrypoint.
#
# The official image maps only a fixed list of CASSANDRA_* variables into
# cassandra.yaml (broadcast_address, cluster_name, endpoint_snitch, ...) —
# verified by reading /usr/local/bin/docker-entrypoint.sh in cassandra:5.0.9 —
# and `authenticator` is not among them. Mounting a whole cassandra.yaml would
# pin us to one Cassandra minor version and the official entrypoint rewrites
# that file in place, so the two settings CLAUDE.md requires are edited here
# instead, before the node starts.
# ---------------------------------------------------------------------------
set -euo pipefail

conf="${CASSANDRA_CONF:-/etc/cassandra}/cassandra.yaml"

sed -ri \
  -e 's/^authenticator:.*/authenticator: PasswordAuthenticator/' \
  -e 's/^authorizer:.*/authorizer: CassandraAuthorizer/' \
  "$conf"

grep -E '^(authenticator|authorizer|role_manager):' "$conf"

exec /usr/local/bin/docker-entrypoint.sh "$@"
