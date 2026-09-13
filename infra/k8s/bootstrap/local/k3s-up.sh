#!/usr/bin/env bash
# A single-node k3s cluster in Docker, for verifying the bootstrap without a VPS.
#
# Why k3s-in-Docker and not Docker Desktop's bundled Kubernetes: the acceptance
# criterion "a pod in `default` cannot reach the data-store namespace" is only
# meaningful on a cluster that *enforces* NetworkPolicy. k3s ships a policy
# controller; Docker Desktop's CNI ignores NetworkPolicy entirely and would
# report every one of these manifests as applied and working while allowing the
# traffic. Running the same k3s version the VPS will run is the point.
#
# What this does NOT prove, and the README says so too: embedded etcd across
# three servers, ServiceLB binding a real node's :80/:443, UFW, and any
# Let's Encrypt issuance (there is no public DNS pointing here).

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"

# Git Bash rewrites anything that looks like a Unix path in an argument, so
# `/var/lib/rancher/k3s` would arrive at the daemon as
# `C:/Program Files/Git/var/...` and Docker rejects the mount. Scoped to the
# `docker` calls rather than exported, so it cannot reach kubectl's arguments.
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }

readonly CONTAINER="${JEIGER_K3S_CONTAINER:-jeiger-k3s}"
readonly KUBECONFIG_OUT="${BOOTSTRAP_DIR}/local/.kubeconfig"
# Deliberately not 6443/80/443: a developer machine usually has something on
# those, and a port clash here looks exactly like a broken cluster.
readonly PORT_API="${JEIGER_K3S_PORT_API:-16443}"
readonly PORT_HTTP="${JEIGER_K3S_PORT_HTTP:-18080}"
readonly PORT_HTTPS="${JEIGER_K3S_PORT_HTTPS:-18443}"

require_cmd docker kubectl

if docker inspect "$CONTAINER" >/dev/null 2>&1; then
  if [[ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" == 'true' ]]; then
    skip "container ${CONTAINER} is already running"
  else
    log "starting existing container ${CONTAINER}"
    docker start "$CONTAINER" >/dev/null
  fi
else
  # The three k3s flags below are the ones 02-install-k3s.sh passes on a VPS, so
  # what gets verified here is what ships: Traefik off (ADR-006), ServiceLB off
  # (the ingress controller binds the host ports itself), Secrets encrypted at
  # rest. Do not comment them inline — a `#` after a line continuation swallows
  # every continued line that follows it, and the flags vanish silently.
  log "creating ${CONTAINER} from ${K3S_IMAGE}"
  docker run --detach \
    --name "$CONTAINER" \
    --hostname jeiger-k3s \
    --privileged \
    --restart unless-stopped \
    --tmpfs /run \
    --tmpfs /var/run \
    --ulimit nproc=65535 \
    --ulimit nofile=65535:65535 \
    --publish "${PORT_API}:6443" \
    --publish "${PORT_HTTP}:80" \
    --publish "${PORT_HTTPS}:443" \
    --volume "jeiger-k3s-server:/var/lib/rancher/k3s" \
    "$K3S_IMAGE" server \
    --disable=traefik \
    --disable=servicelb \
    --secrets-encryption \
    --write-kubeconfig-mode=644 \
    --tls-san=127.0.0.1 \
    --tls-san=host.docker.internal >/dev/null
fi

log "waiting for the API server"
if ! retry 60 5 -- docker exec "$CONTAINER" test -r /etc/rancher/k3s/k3s.yaml; then
  docker logs --tail 40 "$CONTAINER" >&2
  die "k3s never wrote its kubeconfig. Container logs above."
fi

mkdir -p "$(dirname "$KUBECONFIG_OUT")"
docker exec "$CONTAINER" cat /etc/rancher/k3s/k3s.yaml |
  sed "s#https://127.0.0.1:6443#https://127.0.0.1:${PORT_API}#" >"$KUBECONFIG_OUT"
chmod 600 "$KUBECONFIG_OUT"

KUBECONFIG="$(hostpath "$KUBECONFIG_OUT")"
export KUBECONFIG
if ! retry 60 5 -- kubectl wait --for=condition=Ready node --all --timeout=10s; then
  docker logs --tail 40 "$CONTAINER" >&2
  die "no node reached Ready. Container logs above."
fi

log "cluster up. Use it with:"
printf '\n  export KUBECONFIG=%s\n' "$KUBECONFIG_OUT"
printf '  export JEIGER_INGRESS_HTTPS_PORT=%s   # 05-verify.sh reads this\n\n' "$PORT_HTTPS"
kubectl get nodes -o wide
