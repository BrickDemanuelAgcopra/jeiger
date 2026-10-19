#!/bin/sh
# ---------------------------------------------------------------------------
# Start one Redis node of the three-node Sentinel set.
#
# Two things happen before redis-server runs, and neither can be expressed in a
# static config file:
#
#  1. THE CREDENTIALS ARE APPENDED FROM THE SECRET. Nothing checked into this
#     repository carries a password.
#
#  2. THE NODE DECIDES WHETHER IT IS A REPLICA, BY ASKING SENTINEL. This is the
#     part that is easy to get wrong. A naive StatefulSet says "pod 0 is the
#     master, everyone else replicates from pod 0" — which is correct exactly
#     once. After a failover the master is pod 1, and a restarted pod 0 that
#     still believes it is the master comes up with a stale dataset and starts
#     accepting writes: a split brain that Sentinel then resolves by discarding
#     whichever side it did not choose. So every node asks the Sentinel quorum
#     who the master is, and only falls back to "pod 0" when no Sentinel answers
#     — which is true only on the very first start.
#
# The config file lives on the data volume, not on the ConfigMap mount, because
# Redis rewrites it: `replicaof` is recorded there when Sentinel reconfigures a
# node, and a read-only path makes the rewrite fail.
# ---------------------------------------------------------------------------
set -eu

readonly TEMPLATE=/config-template/redis.conf
readonly CONFIG=/data/redis.conf
readonly PASSWORD_FILE=/secrets/REDIS_PASSWORD

: "${POD_NAME:?POD_NAME is required}"
: "${POD_NAMESPACE:?POD_NAMESPACE is required}"
: "${REDIS_HEADLESS_SERVICE:=redis-headless}"
: "${REDIS_MASTER_SET:=jeiger}"
: "${SENTINEL_PORT:=26379}"
: "${REDIS_REPLICAS:=3}"

[ -r "$PASSWORD_FILE" ] || {
  echo 'start-redis: no password mounted at /secrets/REDIS_PASSWORD' >&2
  exit 1
}
password="$(cat "$PASSWORD_FILE")"
[ -n "$password" ] || {
  echo 'start-redis: the mounted password is empty — refusing to start an open Redis' >&2
  exit 1
}

fqdn() { printf '%s.%s.%s.svc.cluster.local' "$1" "$REDIS_HEADLESS_SERVICE" "$POD_NAMESPACE"; }

cp "$TEMPLATE" "$CONFIG"

{
  echo
  echo '# --- appended by start-redis.sh ---'
  # requirepass is what every client authenticates with; masterauth is what THIS
  # node uses when it is a replica connecting to the master. Setting only the
  # first is the classic Sentinel misconfiguration: everything works until the
  # first failover, when the new replica cannot authenticate to the new master
  # and silently serves stale data for ever.
  printf 'requirepass %s\n' "$password"
  printf 'masterauth %s\n' "$password"

  # A stable identity, so `nodetool`-equivalents and Sentinel's own bookkeeping
  # survive a rescheduled pod with a new IP.
  printf 'replica-announce-ip %s\n' "$(fqdn "$POD_NAME")"
  printf 'replica-announce-port 6379\n'

  # maxmemory from the container limit rather than a literal, so it tracks the
  # overlay. 75% leaves room for the copy-on-write fork an RDB save makes and
  # for the replication backlog, neither of which is counted by maxmemory.
  if [ -r /sys/fs/cgroup/memory.max ]; then
    limit="$(cat /sys/fs/cgroup/memory.max)"
  elif [ -r /sys/fs/cgroup/memory/memory.limit_in_bytes ]; then
    limit="$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes)"
  else
    limit=max
  fi
  if [ "$limit" != max ] && [ "$limit" -gt 0 ] 2>/dev/null; then
    printf 'maxmemory %s\n' "$((limit / 4 * 3))"
  else
    echo 'start-redis: no cgroup memory limit visible; leaving maxmemory unset' >&2
  fi
} >> "$CONFIG"

# --- who is the master? -----------------------------------------------------
master=''
i=0
while [ "$i" -lt "$REDIS_REPLICAS" ]; do
  peer="$(fqdn "redis-${i}")"
  # `sentinel get-master-addr-by-name` returns the host and port on two lines,
  # or nothing if this Sentinel has not formed an opinion yet. Sentinel itself
  # needs no password to be *asked* this; `sentinel auth-pass` is how it
  # authenticates to the data nodes, not how it authenticates its own clients.
  #
  # `--raw`, never `--no-raw`: `--no-raw` forces the human format, `1) "host"`,
  # and the line below strips the quotes but not the `1) `. That wrote
  # `replicaof 1) redis-2... 6379`, which Redis refuses as a config error, so
  # every replica that restarted while a Sentinel had an answer crash-looped
  # (prod-data and staging-data, 2026-10-19, after two nodes were powered off).
  # `data-redis.test.ts` runs this script against a real Sentinel.
  answer="$(redis-cli -h "$peer" -p "$SENTINEL_PORT" --raw \
    sentinel get-master-addr-by-name "$REDIS_MASTER_SET" 2>/dev/null || true)"
  candidate="$(printf '%s' "$answer" | head -1 | tr -d '"' | tr -d '\r')"
  case "$candidate" in
    '' | *ERR* | *error*) ;;
    *)
      master="$candidate"
      echo "start-redis: sentinel at ${peer} reports master ${master}"
      break
      ;;
  esac
  i=$((i + 1))
done

if [ -z "$master" ]; then
  # No Sentinel has an opinion, which means this is the first start of the
  # cluster. Pod 0 is the master by convention and everybody else follows it;
  # from this point on the answer comes from Sentinel and never from here.
  master="$(fqdn redis-0)"
  echo "start-redis: no sentinel answered — bootstrapping with ${master} as master"
fi

if [ "$master" = "$(fqdn "$POD_NAME")" ]; then
  echo "start-redis: ${POD_NAME} is the master"
else
  echo "start-redis: ${POD_NAME} replicates from ${master}"
  printf 'replicaof %s 6379\n' "$master" >> "$CONFIG"
fi

exec redis-server "$CONFIG"
