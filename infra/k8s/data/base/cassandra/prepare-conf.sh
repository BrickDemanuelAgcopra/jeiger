#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# initContainer: take a private, writable copy of the image's /etc/cassandra and
# turn on authentication in it.
#
# TWO PROBLEMS, ONE ANSWER.
#
# 1. The official entrypoint REWRITES cassandra.yaml in place at every start —
#    seeds, listen_address, broadcast_address, cluster_name, endpoint_snitch.
#    So the config directory has to be writable, which means the container
#    cannot have `readOnlyRootFilesystem: true` unless /etc/cassandra is a
#    mount. CLAUDE.md asks for a read-only filesystem "where possible"; this is
#    what makes it possible here.
#
# 2. The image maps only a fixed list of CASSANDRA_* variables into
#    cassandra.yaml, and `authenticator` is not among them — verified by reading
#    /usr/local/bin/docker-entrypoint.sh in cassandra:5.0.9. CLAUDE.md requires
#    `PasswordAuthenticator`, and mounting a whole cassandra.yaml of our own
#    would pin the deployment to one Cassandra minor version: the entrypoint
#    would then be rewriting a file whose other 400 lines came from a different
#    release. Editing two lines of the shipped file avoids that.
#
# This is the same reasoning, and the same two `sed` expressions, as
# infra/local/cassandra/entrypoint.sh. When one changes, change both.
# ---------------------------------------------------------------------------
set -euo pipefail

readonly SOURCE_CONF=/etc/cassandra
readonly TARGET_CONF=/conf-out

# `cp -R`, NOT `cp -a`. `-a` implies `--preserve=timestamps`, and the first thing
# it tries to set times on is the destination directory itself — which is the
# emptyDir's root, owned by root and merely group-writable through fsGroup. The
# result is `cp: preserving times for '/conf-out/.': Operation not permitted`, an
# initContainer that fails, and a Cassandra pod stuck in Init:Error with a
# message about timestamps. Nothing here cares when a config file was written,
# and the mode bits `cp` gives a new file from its source are what jvm*.options
# and cassandra-env.sh actually need.
cp -R "${SOURCE_CONF}/." "${TARGET_CONF}/"

sed -ri \
  -e 's/^authenticator:.*/authenticator: PasswordAuthenticator/' \
  -e 's/^authorizer:.*/authorizer: CassandraAuthorizer/' \
  "${TARGET_CONF}/cassandra.yaml"

# The credential cache. Cassandra caches a validated password for
# `credentials_validity_in_ms`, which defaults to 2 s — short enough that a
# rotated password is honoured almost immediately, long enough that a request
# storm does not turn into a read of system_auth per connection. Left at the
# default; named here so the init Job's retry loop has a documented reason.

# Every node in a cluster must agree on these, so they are asserted rather than
# assumed: a node that quietly kept AllowAllAuthenticator would let anything
# with network access read every message in the platform.
grep -E '^(authenticator|authorizer|role_manager):' "${TARGET_CONF}/cassandra.yaml"

if ! grep -q '^authenticator: PasswordAuthenticator$' "${TARGET_CONF}/cassandra.yaml"; then
  echo 'prepare-conf: authenticator was not set — refusing to start an open node' >&2
  exit 1
fi
if ! grep -q '^authorizer: CassandraAuthorizer$' "${TARGET_CONF}/cassandra.yaml"; then
  echo 'prepare-conf: authorizer was not set — role grants would be meaningless' >&2
  exit 1
fi

echo 'prepare-conf: configuration prepared with PasswordAuthenticator + CassandraAuthorizer'
