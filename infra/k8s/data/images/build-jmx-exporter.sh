#!/usr/bin/env bash
# Build the Cassandra JMX exporter sidecar image, and get it where the cluster can
# pull it.
#
#   ./build-jmx-exporter.sh                 # build only
#   ./build-jmx-exporter.sh --load-local    # build, then import into the local k3s
#                                           # container (infra/k8s/bootstrap/local)
#   ./build-jmx-exporter.sh --push <repo>   # build and push, e.g. ghcr.io/<org>
#
# The version, the base image, the jar URL and its checksum all come from
# ../versions.env, so the tag can never claim a version the jar does not carry.
# See jmx-exporter.Dockerfile for why this image exists at all.
#
# NOT YET IN CI, for the same reason `build-postgis.sh` is not:
# `.github/workflows/ci.yml` builds the eight PDD §16 deployables from
# `infra/docker/images.json`, and this is a store sidecar rather than a deployable.
# Until a later prompt publishes it, a cluster pulls it from wherever `--push` put
# it, and `02-deploy.sh` fails loudly with this command in the message if the image
# is missing.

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
    [[ -n $PUSH_REPO ]] || die 'usage: build-jmx-exporter.sh --push <registry/org>'
    ;;
  *) die "unknown argument: $1" ;;
esac

readonly IMAGE_DIR="${DATA_DIR}/images"
readonly LOCAL_TAG="${JMX_EXPORTER_IMAGE_NAME}:${JMX_EXPORTER_IMAGE_TAG}"
readonly JAR='/opt/jmx-exporter/jmx_prometheus_standalone.jar'

# Git Bash rewrites anything that looks like a Unix path in an argument, which
# turns a Dockerfile path into something the daemon rejects. Scoped to `docker`
# rather than exported, so it cannot reach kubectl's arguments.
docker() { MSYS_NO_PATHCONV=1 command docker "$@"; }

log "building ${LOCAL_TAG}"
printf '    base %s\n' "$JMX_EXPORTER_BASE_IMAGE"
printf '    jar  %s\n' "$JMX_EXPORTER_JAR_URL"
docker build \
  --file "$(hostpath "${IMAGE_DIR}/jmx-exporter.Dockerfile")" \
  --build-arg "JMX_EXPORTER_BASE_IMAGE=${JMX_EXPORTER_BASE_IMAGE}" \
  --build-arg "JMX_EXPORTER_VERSION=${JMX_EXPORTER_VERSION}" \
  --build-arg "JMX_EXPORTER_JAR_URL=${JMX_EXPORTER_JAR_URL}" \
  --build-arg "JMX_EXPORTER_JAR_SHA256=${JMX_EXPORTER_JAR_SHA256}" \
  --tag "$LOCAL_TAG" \
  "$(hostpath "$IMAGE_DIR")"

# ---------------------------------------------------------------------------
# Verify the artefact, not the build log
# ---------------------------------------------------------------------------
# This checks the one thing that actually broke twice while the Dockerfile was
# written: WHETHER THE RUNTIME USER CAN READ THE JAR. `ADD` from a URL creates the
# file 0600 and any parent directory it makes 0700, both root-owned — so a
# perfectly built image fails at pod start with
#
#   Error: Unable to access jarfile /opt/jmx-exporter/jmx_prometheus_standalone.jar
#
# which in a data namespace reads as a broken sidecar rather than a file mode.
#
# It deliberately does NOT run the exporter. `jmx_prometheus_standalone` with no
# arguments does not print a usage message and exit — it blocks, so a verification
# step built around that hangs for ever, which is what the first version of this
# script did. WHAT the jar is, rather than what it does, is asserted at build time:
# the Dockerfile greps `Main-Class` out of the manifest and checks for
# `JmxScraper.class`. Whether it can reach JMX is the sidecar's readiness probe.
log 'verifying the built image'
docker run --rm --entrypoint sh "$LOCAL_TAG" -c "
  set -eu
  printf '    java %s\n' \"\$(java -version 2>&1 | head -1)\"
  printf '    uid  %s\n' \"\$(id -u):\$(id -g)\"
  if ! test -r ${JAR}; then
    printf '    the runtime user cannot read the jar:\n' >&2
    ls -ld /opt/jmx-exporter ${JAR} >&2 || true
    exit 1
  fi
  printf '    jar  %s bytes, readable by uid %s\n' \"\$(stat -c %s ${JAR})\" \"\$(id -u)\"
  unzip -p ${JAR} META-INF/MANIFEST.MF | grep -iE '^(Main-Class|Implementation-Version)' | sed 's/^/    /'
"

case "$MODE" in
  build)
    log "built ${LOCAL_TAG}. Use --load-local or --push <registry/org> to make it reachable from a cluster."
    ;;

  load-local)
    # k3s-in-Docker has its own containerd; an image in the host daemon is
    # invisible to it, and the pod fails with ErrImagePull naming an image that
    # `docker images` clearly shows.
    container="${JEIGER_K3S_CONTAINER:-jeiger-k3s}"
    docker inspect "$container" >/dev/null 2>&1 ||
      die "no container named ${container}. Start it with
infra/k8s/bootstrap/local/k3s-up.sh, or set \$JEIGER_K3S_CONTAINER."
    log "importing into ${container}'s containerd"
    docker save "$LOCAL_TAG" | docker exec -i "$container" ctr --namespace k8s.io images import -
    docker exec "$container" ctr --namespace k8s.io images ls name=="docker.io/${LOCAL_TAG}"
    log 'imported. The StatefulSet uses imagePullPolicy: IfNotPresent, which the overlay sets.'
    ;;

  push)
    remote="${PUSH_REPO%/}/${JMX_EXPORTER_IMAGE_NAME##*/}:${JMX_EXPORTER_IMAGE_TAG}"
    confirm_destructive "About to push ${remote}. This publishes an image to a
registry other people pull from."
    docker tag "$LOCAL_TAG" "$remote"
    docker push "$remote"
    log "pushed ${remote}"
    printf '\nPin it by digest in the overlay:\n\n  %s\n\n' \
      "$(docker buildx imagetools inspect "$remote" | grep -m1 '^Digest:' | awk '{print $2}')"
    ;;
esac
