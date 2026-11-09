#!/usr/bin/env bash
# jeiger-node-patch — security updates on one k3s server without an outage
# (TASK-232). Installed as /usr/local/sbin/jeiger-node-patch by
# ../09-node-patching.sh, run by a weekly systemd timer on a different day on
# each server, and again at boot (`--resume`) when it rebooted the server itself.
#
# ## Why this exists
#
# On 2026-11-05 `unattended-upgrade` installed libpcre2 on jeiger-1 while it was
# serving, systemd re-executed itself, and the re-exec stopped SSH, journald and
# networkd without rebooting. The server sat half-alive for four days: pods on
# it stuck, its database replicas stuck, the only Prometheus and Alertmanager
# with it. Updating a server that is still carrying workloads was the mistake,
# so apt now only downloads (01-harden-vps.sh), and this applies.
#
# ## What one run does
#
#   1. Nothing, unless security updates are pending or a reboot is required.
#   2. Nothing, unless every server is Ready and every StatefulSet in the
#      namespaces that matter is at its desired count: patching while degraded
#      is how one failure becomes two.
#   3. Takes the cluster-wide lock (a ConfigMap in kube-system, created or
#      refused atomically), so two servers never patch at once.
#   4. Cordons and drains this server (PodDisruptionBudgets respected). A drain
#      that cannot finish uncordons, releases the lock and stops.
#   5. Applies security updates (`unattended-upgrade`, the same origins
#      01-harden-vps.sh allows) and reboots — always, so nothing is left running
#      against a replaced library.
#   6. At boot (`--resume`): waits for the node to be Ready, uncordons it, waits
#      for every StatefulSet to be whole again, then releases the lock. If the
#      cluster is not whole within RESUME_HEALTHY_MINUTES the lock is KEPT, so no
#      other server patches into a degraded cluster, and the journal says why.
#
# Logs: `journalctl -u jeiger-node-patch -u jeiger-node-patch-resume`.

set -euo pipefail

readonly NODE="${JEIGER_NODE_NAME:-$(hostname)}"
readonly STATE_DIR=/var/lib/jeiger-node-patch
readonly MARKER="${STATE_DIR}/rebooting"
readonly LOCK_NAMESPACE=kube-system
readonly LOCK_NAME=jeiger-node-patch-lock
# The namespaces whose StatefulSets must be whole before and after a patch.
readonly WATCHED_NAMESPACES='prod prod-data observability kube-system'
readonly DRAIN_TIMEOUT="${DRAIN_TIMEOUT:-20m}"
readonly READY_TIMEOUT="${READY_TIMEOUT:-15m}"
readonly RESUME_HEALTHY_MINUTES="${RESUME_HEALTHY_MINUTES:-45}"

log() { printf 'jeiger-node-patch: %s\n' "$*"; }
k() { /usr/local/bin/k3s kubectl --request-timeout=30s "$@"; }
# Long-running calls (drain, wait) bound themselves with --timeout; a per-request
# timeout would cut their watches short.
klong() { /usr/local/bin/k3s kubectl "$@"; }

security_pending() {
  local all security
  # apt-check prints "<updates>;<security updates>" on stderr.
  IFS=';' read -r all security < <(/usr/lib/update-notifier/apt-check 2>&1 >/dev/null)
  log "pending: ${all:-?} updates, ${security:-?} of them security"
  [[ ${security:-0} -gt 0 || -f /var/run/reboot-required ]]
}

cluster_whole() {
  local not_ready short
  not_ready="$(k get nodes --no-headers | awk '$2 != "Ready" { print $1 }')"
  if [[ -n $not_ready ]]; then
    log "servers not Ready: ${not_ready//$'\n'/ }"
    return 1
  fi
  short="$(for ns in $WATCHED_NAMESPACES; do
    k get statefulsets -n "$ns" --no-headers \
      -o custom-columns=NAME:.metadata.name,WANT:.spec.replicas,READY:.status.readyReplicas |
      awk -v ns="$ns" '$2 != $3 { print ns "/" $1 " " ($3 == "<none>" ? 0 : $3) "/" $2 }'
  done)"
  if [[ -n $short ]]; then
    log "StatefulSets below their desired count: ${short//$'\n'/, }"
    return 1
  fi
}

take_lock() {
  if k create configmap "$LOCK_NAME" -n "$LOCK_NAMESPACE" \
    --from-literal=node="$NODE" --from-literal=since="$(date -u +%FT%TZ)" >/dev/null 2>&1; then
    log "took the lock"
    return 0
  fi
  log "another patch holds the lock: $(k get configmap "$LOCK_NAME" -n "$LOCK_NAMESPACE" \
    -o jsonpath='{.data.node} since {.data.since}' 2>&1)"
  return 1
}

release_lock() {
  k delete configmap "$LOCK_NAME" -n "$LOCK_NAMESPACE" --ignore-not-found >/dev/null
  log "released the lock"
}

patch() {
  if ! security_pending; then
    log 'nothing to apply'
    return 0
  fi
  cluster_whole || {
    log 'the cluster is not whole; not patching this week'
    return 0
  }
  take_lock || return 0

  mkdir -p "$STATE_DIR"
  k cordon "$NODE"
  if ! klong drain "$NODE" --ignore-daemonsets --delete-emptydir-data --timeout="$DRAIN_TIMEOUT"; then
    log "drain did not finish within ${DRAIN_TIMEOUT}; uncordoning and stopping"
    k uncordon "$NODE" || true
    release_lock
    return 1
  fi

  # From here a crash or a power cut still ends in --resume at the next boot.
  touch "$MARKER"
  log 'applying security updates'
  unattended-upgrade -v || log 'unattended-upgrade reported a problem; rebooting regardless'
  log 'rebooting'
  systemctl reboot
}

resume() {
  [[ -f $MARKER ]] || {
    log 'no patch in progress'
    return 0
  }
  rm -f "$MARKER"
  log "waiting up to ${READY_TIMEOUT} for ${NODE} to be Ready"
  klong wait --for=condition=Ready "node/${NODE}" --timeout="$READY_TIMEOUT" || true
  k uncordon "$NODE"

  local deadline=$((SECONDS + RESUME_HEALTHY_MINUTES * 60))
  until cluster_whole; do
    if ((SECONDS >= deadline)); then
      log "the cluster is not whole ${RESUME_HEALTHY_MINUTES} minutes after the reboot. KEEPING the
lock so no other server patches; release it by hand once fixed:
  sudo k3s kubectl -n ${LOCK_NAMESPACE} delete configmap ${LOCK_NAME}"
      return 1
    fi
    sleep 30
  done
  release_lock
  log 'patched and whole again'
}

case "${1-}" in
  '') patch ;;
  --resume) resume ;;
  --check)
    security_pending || true
    cluster_whole && log 'the cluster is whole'
    ;;
  *)
    printf 'usage: %s [--resume|--check]\n' "$0" >&2
    exit 2
    ;;
esac
