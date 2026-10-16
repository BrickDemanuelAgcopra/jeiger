#!/usr/bin/env bash
# Install k3s on a hardened host — ADR-006.
#
# Three roles, and the order across the fleet matters:
#
#   K3S_ROLE=server-init    the FIRST server. Run this alone, wait for it, then
#                           read the token it prints.
#   K3S_ROLE=server-join    every other server. Needs K3S_URL and K3S_TOKEN.
#   K3S_ROLE=agent          every agent. Needs K3S_URL and K3S_TOKEN.
#
#   K3S_ROLE=server-init PRIVATE_IP=10.0.0.11 PUBLIC_IP=203.0.113.11 \
#     K3S_SERVER_COUNT=3 TLS_SAN=api.jeiger.com sudo -E ./02-install-k3s.sh
#
#   K3S_ROLE=server-join PRIVATE_IP=10.0.0.12 PUBLIC_IP=203.0.113.12 \
#     K3S_URL=https://10.0.0.11:6443 K3S_TOKEN=... sudo -E ./02-install-k3s.sh
#
# Decisions worth knowing before changing any flag:
#
#  * --disable traefik. ADR-006, and it has to happen at install time: k3s deploys
#    Traefik from a HelmChart CR on first start, and removing it afterwards leaves
#    two controllers contending for the nodes' :80/:443 with no clear loser.
#
#  * --disable servicelb. Nothing needs a LoadBalancer Service — the ingress
#    controller binds the host ports directly (values/nginx-ingress.values.yaml),
#    and klipper would try to bind the same two ports. It also MASQUERADEs, which
#    would hide every client's real IP from the per-IP throttle buckets.
#
#  * metrics-server is NOT disabled. k3s's copy is the one the platform uses, and
#    04-install-addons.sh asserts it rather than installing a second.
#
#  * --secrets-encryption. Secrets are encrypted at rest in etcd. It is not a
#    substitute for Sealed Secrets (ADR-007) — that protects the git repository,
#    this protects a stolen disk or an etcd backup — and it cannot be turned on
#    later without re-encrypting every existing Secret.
#
#  * --cluster-init only when K3S_SERVER_COUNT >= 3. With fewer servers, embedded
#    etcd is a liability rather than HA: a two-member cluster loses quorum when
#    either member goes down, which is strictly worse than the single-node SQLite
#    that k3s uses otherwise.
#
#  * --flannel-iface on the private NIC. Without it flannel may pick the public
#    interface, and then all pod-to-pod traffic crosses the internet unencrypted
#    while the UFW rules — which only allow VXLAN from the private CIDR — drop it.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

require_root
require_cmd curl sha256sum systemctl
require_env K3S_ROLE PRIVATE_IP

readonly K3S_SERVER_COUNT="${K3S_SERVER_COUNT:-1}"
readonly PRIVATE_IFACE="${PRIVATE_IFACE:-$(ip -o -4 addr show | awk -v ip="$PRIVATE_IP" '$4 ~ "^"ip"/" {print $2; exit}')}"

[[ -n $PRIVATE_IFACE ]] ||
  die "no interface carries ${PRIVATE_IP}. Set \$PRIVATE_IFACE explicitly, and
check that the Contabo private network is attached — \`ip -4 addr\` shows what is."

if [[ -n ${PUBLIC_IP-} && $PUBLIC_IP == "$PRIVATE_IP" ]]; then
  die 'PUBLIC_IP and PRIVATE_IP are the same address. If this host has no private
network, say so explicitly by leaving PUBLIC_IP unset — but note that every
node-to-node UFW rule in 01-harden-vps.sh is scoped to the private CIDR, so a
single-homed fleet needs that script revisited first.'
fi

# ---------------------------------------------------------------------------
# Idempotence. k3s's installer is re-runnable, but re-running it with *different*
# flags silently rewrites the systemd unit and restarts the node, which on a
# server means a control-plane bounce. So an installed k3s at the pinned version
# is left alone unless K3S_FORCE_REINSTALL=1.
# ---------------------------------------------------------------------------
if command -v k3s >/dev/null 2>&1; then
  installed="$(k3s --version 2>/dev/null | awk '/^k3s/ {print $3}')"
  if [[ $installed == "$K3S_VERSION" && ${K3S_FORCE_REINSTALL-} != '1' ]]; then
    skip "k3s ${K3S_VERSION} is already installed; set K3S_FORCE_REINSTALL=1 to re-run"
    systemctl is-active --quiet k3s 2>/dev/null ||
      systemctl is-active --quiet k3s-agent 2>/dev/null ||
      warn 'k3s is installed but neither k3s nor k3s-agent is active.'
    exit 0
  fi
  warn "k3s ${installed:-unknown} is installed; this bootstrap pins ${K3S_VERSION}"
fi

# ---------------------------------------------------------------------------
# The installer, verified before it runs.
#
# `curl ... | sh` as root is the most dangerous line in this repository, so the
# download and the execution are separate steps with a pinned checksum between
# them. The URL is the tag's install.sh, not https://get.k3s.io, because get.k3s.io
# serves master and its content changes under a pinned hash.
# ---------------------------------------------------------------------------
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

log "fetching the k3s ${K3S_VERSION} installer"
fetch_verified "$K3S_INSTALL_URL" "$K3S_INSTALL_SHA256" "${TMP}/install.sh"
chmod 0755 "${TMP}/install.sh"

# ---------------------------------------------------------------------------
# Flags
# ---------------------------------------------------------------------------
args=(
  "--node-ip=${PRIVATE_IP}"
  "--flannel-iface=${PRIVATE_IFACE}"
)
[[ -n ${PUBLIC_IP-} ]] && args+=("--node-external-ip=${PUBLIC_IP}")

server_args=(
  '--disable=traefik'
  '--disable=servicelb'
  '--secrets-encryption'
  # The address the apiserver publishes in the `kubernetes` EndpointSlice and
  # the one every other server's tunnel dials. k3s defaults it to
  # --node-external-ip, and on this fleet that is the public address, where UFW
  # admits 6443 from the private CIDR only: pods timed out on 10.43.0.1:443 and
  # `kubectl logs` on another node answered 502 (TASK-108b, first bootstrap).
  "--advertise-address=${PRIVATE_IP}"
  "--tls-san=${PRIVATE_IP}"
)
[[ -n ${PUBLIC_IP-} ]] && server_args+=("--tls-san=${PUBLIC_IP}")
# The name in the kubeconfig CI and operators will use. Without it, a certificate
# valid only for an IP means every kubectl needs --insecure-skip-tls-verify, and
# that habit outlives the reason for it.
[[ -n ${TLS_SAN-} ]] && server_args+=("--tls-san=${TLS_SAN}")

case "$K3S_ROLE" in
  server-init)
    if ((K3S_SERVER_COUNT >= 3)); then
      log "first server of ${K3S_SERVER_COUNT} — embedded etcd (--cluster-init)"
      server_args+=('--cluster-init')
      # Embedded etcd's metrics on the private address as well as 127.0.0.1, for
      # the kubeEtcd scrape (TASK-108z). 08-etcd-metrics.sh sets the same thing on
      # a server installed before this line existed.
      server_args+=('--etcd-expose-metrics')
    else
      warn "K3S_SERVER_COUNT=${K3S_SERVER_COUNT}: no --cluster-init, so this is a
single-server cluster on SQLite. Two etcd members lose quorum when either one
stops, which is worse than one node that is honestly one node. Re-run with
K3S_SERVER_COUNT=3 once there are three servers to join."
    fi
    export INSTALL_K3S_EXEC="server ${server_args[*]} ${args[*]}"
    ;;
  server-join)
    require_env K3S_URL K3S_TOKEN
    ((K3S_SERVER_COUNT >= 3)) ||
      die "joining a server needs K3S_SERVER_COUNT>=3; the first server was
installed without --cluster-init and has no etcd for this one to join."
    # A joining server runs an etcd member too, so it serves the metrics as well.
    export INSTALL_K3S_EXEC="server --server=${K3S_URL} --etcd-expose-metrics ${server_args[*]} ${args[*]}"
    export K3S_TOKEN
    ;;
  agent)
    require_env K3S_URL K3S_TOKEN
    export INSTALL_K3S_EXEC="agent ${args[*]}"
    export K3S_URL K3S_TOKEN
    ;;
  *)
    die "K3S_ROLE must be server-init, server-join or agent — not '${K3S_ROLE}'"
    ;;
esac

export INSTALL_K3S_VERSION="$K3S_VERSION"
export INSTALL_K3S_SKIP_DOWNLOAD=false
# The kubeconfig stays root-only. 0644 is the convenience flag everybody reaches
# for, and it makes cluster-admin readable by every account on the host.
export K3S_KUBECONFIG_MODE=600

log "installing k3s ${K3S_VERSION} as ${K3S_ROLE}"
printf '%s  %s\n' 'exec:' "$INSTALL_K3S_EXEC"
"${TMP}/install.sh"

# ---------------------------------------------------------------------------
# Wait, then say what the next host needs.
# ---------------------------------------------------------------------------
if [[ $K3S_ROLE == 'agent' ]]; then
  retry 60 5 -- systemctl is-active --quiet k3s-agent ||
    die 'k3s-agent did not become active. `journalctl -u k3s-agent -n 50`.'
  log 'agent running. Check it from a server with `kubectl get nodes`.'
  exit 0
fi

retry 60 5 -- systemctl is-active --quiet k3s ||
  die 'k3s did not become active. `journalctl -u k3s -n 50`.'

log 'waiting for this node to report Ready'
retry 60 5 -- kube wait --for=condition=Ready node --all --timeout=10s ||
  die 'the node never reached Ready. `k3s kubectl describe node` and the journal.'

kube get nodes -o wide

if [[ $K3S_ROLE == 'server-init' ]]; then
  cat <<EOF

$(printf '%s' "$C_GREEN")First server up.$(printf '%s' "$C_OFF") The other hosts need two values from this one:

  K3S_URL=https://${PRIVATE_IP}:6443
  K3S_TOKEN=\$(sudo cat /var/lib/rancher/k3s/server/node-token)

The token is a credential: it joins a node to the control plane. Move it over SSH
or the provider's console, never through a chat or a commit — and note that it is
NOT the same thing as a SealedSecret, which is the only kind of secret this
repository may hold.

Then, on this host: ./03-apply-cluster-config.sh
EOF
fi
