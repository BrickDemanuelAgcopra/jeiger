#!/usr/bin/env bash
# Build the CloudNativePG operand image, and get it where the cluster can pull it.
#
#   ./build-postgis.sh                 # build only
#   ./build-postgis.sh --load-local    # build, then import into the local k3s
#                                      # container (infra/k8s/bootstrap/local)
#   ./build-postgis.sh --push <repo>   # build and push, e.g. ghcr.io/<org>
#
# The version, the base image and the tag all come from ../versions.env, so the
# tag can never claim a major the base does not carry. See postgis.Dockerfile
# for why this image exists at all.
#
# PUBLISHED BY `.github/workflows/operand-images.yml` (TASK-096b), which runs this
# script with `--push ghcr.io/<owner>`: this is an operand, not one of the
# deployables `infra/docker/images.json` lists, so no release tag builds it. The
# data overlays pin the digest that run prints.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

require_cmd docker

MODE='build'
PUSH_REPO=''
case "${1-}" in
  '') ;;
  --load-local) MODE='load-local' ;;
  --push)
    MODE='push'
    PUSH_REPO="${2-}"
    [[ -n $PUSH_REPO ]] || die 'usage: build-postgis.sh --push <registry/org>'
    ;;
  *) die "unknown argument: $1" ;;
esac

readonly IMAGE_DIR="${DATA_DIR}/images"
readonly LOCAL_TAG="${POSTGIS_IMAGE_NAME}:${POSTGIS_IMAGE_TAG}"

# Git Bash rewrites anything that looks like a Unix path in an argument, which
# turns a Dockerfile path into something the daemon rejects. Scoped to `docker`
# rather than exported, so it cannot reach kubectl's arguments.
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }

log "building ${LOCAL_TAG}"
printf '    base %s\n' "$POSTGRES_BASE_IMAGE"
docker build \
  --file "$(hostpath "${IMAGE_DIR}/postgis.Dockerfile")" \
  --build-arg "POSTGRES_BASE_IMAGE=${POSTGRES_BASE_IMAGE}" \
  --build-arg "PG_MAJOR=${POSTGRES_MAJOR}" \
  --tag "$LOCAL_TAG" \
  "$(hostpath "$IMAGE_DIR")"

# Proof the thing that matters is in the image it just produced, rather than a
# build that succeeded. `psql` is not run — the server is not up — so this is a
# file check, the same one the Dockerfile makes, repeated against the artefact.
log 'verifying the extensions are present in the built image'
docker run --rm --entrypoint sh "$LOCAL_TAG" -c "
  set -eu
  for e in postgis pgcrypto citext pg_trgm; do
    # The check that fails. A missing file would otherwise only empty the
    # version below: a failing command substitution in an argument does not
    # trip set -e, so this step printed and passed (prod operator, PR #11).
    test -f /usr/share/postgresql/${POSTGRES_MAJOR}/extension/\$e.control || {
      echo \"    missing extension: \$e\" >&2
      exit 1
    }
    printf '    %-10s %s\n' \"\$e\" \"\$(sed -n \"s/^default_version = //p\" \
      /usr/share/postgresql/${POSTGRES_MAJOR}/extension/\$e.control)\"
  done
  printf '    server     %s\n' \"\$(postgres --version)\"
"

case "$MODE" in
  build)
    log "built ${LOCAL_TAG}. Use --load-local or --push <registry/org> to make it reachable from a cluster."
    ;;

  load-local)
    # k3s-in-Docker has its own containerd; an image in the host daemon is
    # invisible to it, and the pod fails with ErrImagePull naming an image that
    # `docker images` clearly shows. `ctr images import` is the bridge.
    container="${JEIGER_K3S_CONTAINER:-jeiger-k3s}"
    docker inspect "$container" >/dev/null 2>&1 ||
      die "no container named ${container}. Start it with
infra/k8s/bootstrap/local/k3s-up.sh, or set \$JEIGER_K3S_CONTAINER."
    log "importing into ${container}'s containerd"
    docker save "$LOCAL_TAG" | docker exec -i "$container" ctr --namespace k8s.io images import -
    docker exec "$container" ctr --namespace k8s.io images ls name=="docker.io/${LOCAL_TAG}"
    log 'imported. The Cluster must set imagePullPolicy: IfNotPresent, which the overlay does.'
    ;;

  push)
    remote="${PUSH_REPO%/}/${POSTGIS_IMAGE_NAME##*/}:${POSTGIS_IMAGE_TAG}"
    confirm_destructive "About to push ${remote}. This publishes an image to a
registry other people pull from."
    docker tag "$LOCAL_TAG" "$remote"
    docker push "$remote"
    log "pushed ${remote}"
    printf '\nPin it by digest in the overlay:\n\n  %s\n\n' \
      "$(docker buildx imagetools inspect "$remote" | grep -m1 '^Digest:' | awk '{print $2}')"
    ;;
esac
