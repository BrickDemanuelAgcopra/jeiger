#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Mounted into /docker-entrypoint-initdb.d/ and run once, over the container's
# unix socket, by the official postgres entrypoint.
#
# It exists because the entrypoint executes bare .sql files with no way to pass
# a value in: the per-app role passwords come from the container environment,
# so the SQL is run through psql here with -v bindings instead. The .sql files
# themselves live in /opt/jeiger/sql and are the reviewable artefact.
# ---------------------------------------------------------------------------
set -euo pipefail

for var in PG_API_PASSWORD PG_WORKER_PASSWORD PG_INDEXER_PASSWORD PG_GAME_PASSWORD; do
  if [ -z "${!var:-}" ]; then
    echo "jeiger-init: $var is not set — refusing to create a role without a password" >&2
    exit 1
  fi
done

run() {
  echo "jeiger-init: applying $1"
  psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    --no-psqlrc --set ON_ERROR_STOP=1 \
    --set api_password="$PG_API_PASSWORD" \
    --set worker_password="$PG_WORKER_PASSWORD" \
    --set indexer_password="$PG_INDEXER_PASSWORD" \
    --set game_password="$PG_GAME_PASSWORD" \
    --file "/opt/jeiger/sql/$1"
}

run 01-extensions.sql
run 02-roles.sql
run 03-grants.sql

echo "jeiger-init: postgres ready — roles jeiger_api, jeiger_worker, jeiger_indexer, jeiger_game created"
