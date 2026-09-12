#!/bin/sh
# ---------------------------------------------------------------------------
# Start the Sentinel that watches the three-node set (PDD §16: "Redis
# (sentinel)").
#
# Sentinel is what performs the failover. It is NOT what the application
# connects to: `apps/api` uses `new Redis(REDIS_URL)` and ioredis has no
# Sentinel URL form, so an HAProxy in front of the three nodes presents the
# current master at one address (see haproxy.cfg.template, and ADR-044 §6).
# Sentinel decides; HAProxy follows.
#
# The config file lives on a writable volume because Sentinel rewrites it
# constantly: the current master, the other Sentinels it has discovered, the
# replicas, and the epoch of the last failover all end up in that file. A
# read-only ConfigMap mount makes Sentinel exit at startup.
# ---------------------------------------------------------------------------
set -eu

readonly CONFIG=/sentinel/sentinel.conf
readonly PASSWORD_FILE=/secrets/REDIS_PASSWORD

: "${POD_NAME:?POD_NAME is required}"
: "${POD_NAMESPACE:?POD_NAMESPACE is required}"
: "${REDIS_HEADLESS_SERVICE:=redis-headless}"
: "${REDIS_MASTER_SET:=jeiger}"
: "${REDIS_QUORUM:=2}"
: "${REDIS_REPLICAS:=3}"

password="$(cat "$PASSWORD_FILE")"
[ -n "$password" ] || {
  echo 'start-sentinel: the mounted password is empty' >&2
  exit 1
}

fqdn() { printf '%s.%s.%s.svc.cluster.local' "$1" "$REDIS_HEADLESS_SERVICE" "$POD_NAMESPACE"; }

# The initial master. Sentinel only needs to be told one address it can reach;
# it discovers the replicas and the other Sentinels from there, and rewrites
# this file with whatever it learns. So this value is a starting point, not a
# statement — and it is only ever consulted on a fresh volume.
if [ ! -s "$CONFIG" ]; then
  master=''
  i=0
  while [ "$i" -lt "$REDIS_REPLICAS" ]; do
    peer="$(fqdn "redis-${i}")"
    role="$(redis-cli -h "$peer" -p 6379 -a "$password" --no-auth-warning \
      info replication 2>/dev/null | tr -d '\r' | sed -n 's/^role://p')"
    if [ "$role" = master ]; then
      master="$peer"
      break
    fi
    i=$((i + 1))
  done
  [ -n "$master" ] || master="$(fqdn redis-0)"
  echo "start-sentinel: seeding with master ${master}"

  cat > "$CONFIG" <<EOF
port 26379
# Sentinel must be reachable by the other Sentinels, so protected-mode cannot
# refuse them — the NetworkPolicy on this namespace is what keeps the port
# private, and \`sentinel auth-pass\` below is what authenticates Sentinel to the
# data nodes.
protected-mode no
dir /sentinel

# Announce a DNS name rather than an IP: a rescheduled pod changes address, and
# a Sentinel quorum that remembers the old one loses a vote exactly when it
# needs three.
sentinel announce-ip $(fqdn "$POD_NAME")
sentinel announce-port 26379

# resolve-hostnames is what makes every 'sentinel monitor'/'announce-ip' above
# legal at all: without it Sentinel rejects a hostname and demands an address.
sentinel resolve-hostnames yes
sentinel announce-hostnames yes

sentinel monitor ${REDIS_MASTER_SET} ${master} 6379 ${REDIS_QUORUM}
sentinel auth-pass ${REDIS_MASTER_SET} ${password}

# 5 s before a node is called subjectively down. Shorter would make a GC pause
# or a busy node look like a failure; longer means the platform spends that long
# writing to nothing — and with maxRetriesPerRequest unbounded on the queue
# connection (apps/api/src/infra/redis/redis.factory.ts), those writes queue
# rather than fail, so the cost of waiting is bounded.
sentinel down-after-milliseconds ${REDIS_MASTER_SET} 5000

# One replica reconfigured at a time, so a failover never leaves the new master
# serving two full resyncs at once.
sentinel parallel-syncs ${REDIS_MASTER_SET} 1

# The window in which a failover must complete before Sentinel tries again.
sentinel failover-timeout ${REDIS_MASTER_SET} 30000
EOF
else
  echo 'start-sentinel: reusing the existing sentinel.conf (it records the current master)'
fi

exec redis-sentinel "$CONFIG"
