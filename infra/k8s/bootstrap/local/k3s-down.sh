#!/usr/bin/env bash
# Tears the local verification cluster down, including its containerd volume.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"

readonly CONTAINER="${JEIGER_K3S_CONTAINER:-jeiger-k3s}"

# See k3s-up.sh: Git Bash would rewrite the container paths docker receives.
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }

require_cmd docker

if docker inspect "$CONTAINER" >/dev/null 2>&1; then
  log "removing ${CONTAINER}"
  docker rm --force --volumes "$CONTAINER" >/dev/null
else
  skip "no container ${CONTAINER}"
fi

if docker volume inspect jeiger-k3s-server >/dev/null 2>&1; then
  log 'removing volume jeiger-k3s-server'
  docker volume rm jeiger-k3s-server >/dev/null
else
  skip 'no volume jeiger-k3s-server'
fi

rm -f "${BOOTSTRAP_DIR}/local/.kubeconfig"
log 'done.'
