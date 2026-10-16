#!/usr/bin/env bash
# Serve embedded etcd's metrics on this server's private address (TASK-108z).
#
# Usage, on ONE k3s server at a time, as the admin user:
#   sudo ./08-etcd-metrics.sh            # drop-in + restart k3s on this node
#   sudo ./08-etcd-metrics.sh --verify   # read-only: is it on, and healthy?
#
# k3s v1.36.4 embeds etcd v3.6.14, which always serves Prometheus metrics on
# http://127.0.0.1:2381. `etcd-expose-metrics: true` adds the node's advertised
# address — the PRIVATE one, `--advertise-address` in 02-install-k3s.sh — on the
# same port (k3s `pkg/etcd/etcd.go`, `listenMetricsURLs`). That is what the
# kubeEtcd scrape in `infra/observability/values/kube-prometheus-stack.prod.values.yaml`
# reads, so the alerts in `alerts/node-stalls.rules.yaml` have series.
#
# What reaches :2381 on the private address: only what UFW's (c2) rule in
# 01-harden-vps.sh admits, `from PRIVATE_CIDR to any port 2381`. The pod-CIDR
# rule is not enough, because flannel masquerades a pod's packet to another
# node's IP, so Prometheus's scrape arrives from its node's private address. The
# first prod install lacked the rule and the scrape timed out on every remote
# member. So this refuses to restart k3s without the rule, and --verify checks
# it. The public interface is not bound. The listener is plain HTTP and serves
# metrics and /health only; no key, no write.
#
# ## Why one node at a time, and the checks before each
#
# Restarting k3s restarts this node's API server and its etcd member; the
# containers keep running. With three members, one restarting leaves two, which
# is quorum. Two restarting at once is not. So this refuses to start unless all
# three nodes are Ready and this member reports a leader, and it ends only when
# the node is Ready again with the metrics on its private address. Run the next
# server only after this one prints `OK`.
#
# Re-running on a node that is already done changes nothing and says so. A new
# server gets the flag from 02-install-k3s.sh and never needs this.
#
# To undo: rm the drop-in below and `systemctl restart k3s`, one node at a time.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

VERIFY_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --verify) VERIFY_ONLY=1 ;;
    *) die "unknown argument: ${arg}" ;;
  esac
done

readonly DROPIN='/etc/rancher/k3s/config.yaml.d/20-etcd-metrics.yaml'
readonly EXPECTED_SERVERS=3

require_root
require_cmd kubectl curl systemctl ufw

NODE="$(hostname)"
readonly NODE
PRIVATE_IP="$(kube get node "$NODE" -o 'jsonpath={.status.addresses[?(@.type=="InternalIP")].address}')"
readonly PRIVATE_IP
[[ -n $PRIVATE_IP ]] || die "node ${NODE} has no InternalIP: is this a k3s server of this cluster?"

# has_leader <host> — etcd's own answer, from its metrics on <host>:2381.
# Read into a variable first: `curl | grep -q` under pipefail fails when grep
# stops at the first match and curl dies of SIGPIPE, so a healthy member would
# read as leaderless.
has_leader() {
  local body
  body="$(curl -fsS --max-time 5 "http://$1:2381/metrics" 2>/dev/null)" || return 1
  grep -qx 'etcd_server_has_leader 1' <<<"$body"
}

# ufw_admits_metrics — UFW has an ALLOW for 2381/tcp (01-harden-vps.sh (c2)).
# Read into a variable first, for the same SIGPIPE reason as has_leader.
ufw_admits_metrics() {
  local status
  status="$(ufw status 2>/dev/null)" || return 1
  grep -qE '^2381/tcp +ALLOW( IN)? +[0-9]' <<<"$status"
}
readonly UFW_FIX="ufw allow from <PRIVATE_CIDR> to any port 2381 proto tcp comment 'etcd metrics (prometheus, masqueraded)'"

node_ready() {
  [[ "$(kube get node "$NODE" -o 'jsonpath={.status.conditions[?(@.type=="Ready")].status}' 2>/dev/null)" == True ]]
}

ready_servers() {
  kube get nodes -l node-role.kubernetes.io/etcd=true \
    -o 'jsonpath={range .items[*]}{.status.conditions[?(@.type=="Ready")].status}{"\n"}{end}' |
    grep -cx True || true
}

verify() {
  local failures=0
  if has_leader 127.0.0.1; then
    log "etcd on ${NODE} has a leader (127.0.0.1:2381)"
  else
    warn "etcd on ${NODE} reports no leader on 127.0.0.1:2381"
    failures=$((failures + 1))
  fi
  if has_leader "$PRIVATE_IP"; then
    log "metrics served on ${PRIVATE_IP}:2381"
  else
    warn "no etcd metrics on ${PRIVATE_IP}:2381"
    failures=$((failures + 1))
  fi
  if ufw_admits_metrics; then
    log 'UFW admits 2381/tcp from the private network (Prometheus on another node)'
  else
    warn "UFW has no ALLOW for 2381/tcp: Prometheus on another node times out. ${UFW_FIX}"
    failures=$((failures + 1))
  fi
  local ready
  ready="$(ready_servers)"
  if ((ready == EXPECTED_SERVERS)); then
    log "${ready}/${EXPECTED_SERVERS} etcd servers Ready"
  else
    warn "${ready}/${EXPECTED_SERVERS} etcd servers Ready"
    failures=$((failures + 1))
  fi
  ((failures == 0))
}

finish() {
  if verify; then
    log "OK — ${NODE}$1"
  else
    die "${NODE}: see the warnings above."
  fi
}

if ((VERIFY_ONLY)); then
  finish ''
  exit 0
fi

if [[ -f $DROPIN ]] && has_leader "$PRIVATE_IP"; then
  skip "${DROPIN} is in place and ${PRIVATE_IP}:2381 serves metrics: nothing to do"
  finish ''
  exit 0
fi

log 'before the restart'
ready="$(ready_servers)"
((ready == EXPECTED_SERVERS)) ||
  die "${ready}/${EXPECTED_SERVERS} etcd servers are Ready. Restarting one more could cost quorum: wait until all are Ready."
has_leader 127.0.0.1 ||
  die "etcd on ${NODE} reports no leader. Do not restart it now; find out why first (journalctl -u k3s)."
ufw_admits_metrics ||
  die "UFW has no ALLOW for 2381/tcp, so a restart would serve metrics no other node can scrape. First: ${UFW_FIX}"
log "${ready}/${EXPECTED_SERVERS} servers Ready, this member has a leader, and UFW admits 2381/tcp"

mkdir -p "$(dirname "$DROPIN")"
cat >"$DROPIN" <<'YAML'
# Written by infra/k8s/bootstrap/08-etcd-metrics.sh (TASK-108z): serve embedded
# etcd's metrics on the node's private address as well as 127.0.0.1, for the
# kubeEtcd scrape. A drop-in, so re-running the k3s installer keeps it.
etcd-expose-metrics: true
YAML
chmod 0600 "$DROPIN"

log 'restarting k3s (the containers keep running)'
systemctl restart k3s
retry 60 5 -- kube get node "$NODE" >/dev/null 2>&1 ||
  die "the API server on ${NODE} did not come back. \`journalctl -u k3s -n 100\` says why.
To undo: rm ${DROPIN} && systemctl restart k3s"
retry 60 5 -- has_leader "$PRIVATE_IP" ||
  die "k3s is back but ${PRIVATE_IP}:2381 serves no metrics with a leader. \`journalctl -u k3s -n 100\`.
To undo: rm ${DROPIN} && systemctl restart k3s"
retry 60 5 -- node_ready || die "${NODE} did not become Ready again."

finish '. Run the next server now.'
