#!/bin/sh
# ---------------------------------------------------------------------------
# Produce haproxy.cfg from the template, filling in the two things a checked-in
# file cannot carry: the Redis password, and this namespace's DNS suffix.
#
# HAProxy DOES NOT APPLY resolv.conf SEARCH DOMAINS. `parse-resolv-conf` reads
# the nameserver lines and nothing else, so `redis-0.redis-headless` — which
# every other pod in the namespace resolves without thinking — is unresolvable
# here. Every server line has to be a fully-qualified name, which is why this
# script exists rather than a static ConfigMap.
# ---------------------------------------------------------------------------
set -eu

readonly TEMPLATE=/config-template/haproxy.cfg.template
readonly OUTPUT=/config/haproxy.cfg
readonly PASSWORD_FILE=/secrets/REDIS_PASSWORD

: "${POD_NAMESPACE:?POD_NAMESPACE is required}"
: "${REDIS_HEADLESS_SERVICE:=redis-headless}"
: "${REDIS_REPLICAS:=3}"

password="$(cat "$PASSWORD_FILE")"
[ -n "$password" ] || {
  echo 'render-haproxy: the mounted password is empty' >&2
  exit 1
}

domain="${REDIS_HEADLESS_SERVICE}.${POD_NAMESPACE}.svc.cluster.local"

# The server lines, generated rather than listed, so the replica count is one
# number in one place.
#
#   init-addr last,libc,none   start even when DNS is not answering yet, using
#                              the last known address or none at all. Without
#                              it HAProxy REFUSES TO START if a single server
#                              name does not resolve — so a cold namespace
#                              where Redis is still pulling its image produces
#                              an HAProxy in CrashLoopBackOff, and the symptom
#                              is "Redis is down" rather than "Redis is slow".
#   resolvers cluster          re-resolve continuously: a rescheduled Redis pod
#                              has a new IP, and a proxy that resolved once at
#                              boot would hold the old one for ever.
#   on-marked-down shutdown-sessions
#                              when a node fails the role:master check, cut
#                              every session HAProxy holds to it (logged with
#                              termination code 'D'). Without it a Sentinel
#                              failover moves only *new* connections: the
#                              long-lived BullMQ and XREADGROUP sockets stay
#                              on the demoted node and every write answers
#                              READONLY until the pods restart (staging rc.7,
#                              TASK-108w). Cut, they reconnect through here
#                              to the new master. `apps/api` also reconnects
#                              on READONLY (`redisReconnectOnError`). Each
#                              recovers a client on its own; both ship so a
#                              proxy or client not yet rolled out does not
#                              leave the platform stuck. The keyword is in the
#                              HAProxy 3.4 manual (doc/configuration.txt at
#                              v3.4.4, the pinned image).
servers=''
i=0
while [ "$i" -lt "$REDIS_REPLICAS" ]; do
  servers="${servers}    server redis-${i} redis-${i}.${domain}:6379 check inter 1s fall 2 rise 2 on-marked-down shutdown-sessions resolvers cluster init-addr last,libc,none
"
  i=$((i + 1))
done

# Rendered beside the live file and renamed over it, never written in place.
# This init container runs again in the SAME pod whenever the pod's sandbox is
# re-created (a node reboot), and the emptyDir still holds the previous
# render, mode 0400: `> "$OUTPUT"` could not open it ("Permission denied"), so
# every proxy on a rebooted node stayed down and staging lost Redis entirely
# (2026-10-19, TASK-119). The directory is writable, so a rename replaces the
# read-only file. `data-redis.test.ts` runs this script twice as uid 99.
rendered="${OUTPUT}.new"
rm -f "$rendered"

# The password reaches the config only here. `sed` with a `|` delimiter because
# a generated password may contain `/`; the value is written to a file on an
# emptyDir that only this pod can read, and never to a log or an argument list.
sed -e "s|__REDIS_PASSWORD__|${password}|g" "$TEMPLATE" > "$rendered"

# Append the generated backend servers at the marker.
printf '%s' "$servers" >> "$rendered"

chmod 0400 "$rendered"

# Prove the result parses before the main container tries to start on it. A
# broken config here is an initContainer that fails with the parse error in its
# log, rather than a CrashLoopBackOff whose log is truncated at the same error
# every ten seconds. Checked before the rename, so a bad render never replaces
# a good one.
haproxy -c -f "$rendered"
mv -f "$rendered" "$OUTPUT"

echo 'render-haproxy: configuration written and validated'
echo "render-haproxy: backend is ${REDIS_REPLICAS} node(s) under ${domain}"
