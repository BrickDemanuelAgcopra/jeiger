#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# Wrapper around the official postgres entrypoint.
#
# PostgreSQL refuses to start when its private key is group- or world-readable,
# and a bind mount from a Windows or macOS host always presents 0755 root:root.
# So the key is copied into the container with the ownership and mode the
# server demands *before* the real entrypoint runs — the temporary server the
# official entrypoint starts for init scripts uses the same -c ssl arguments,
# so this cannot be deferred to /docker-entrypoint-initdb.d.
# ---------------------------------------------------------------------------
set -euo pipefail

if [ "$(id -u)" = '0' ]; then
  install -d -o postgres -g postgres -m 0700 /var/lib/postgresql/tls
  install -o postgres -g postgres -m 0600 /run/jeiger/certs/server.key /var/lib/postgresql/tls/server.key
  install -o postgres -g postgres -m 0644 /run/jeiger/certs/server.crt /var/lib/postgresql/tls/server.crt
fi

exec /usr/local/bin/docker-entrypoint.sh "$@"
