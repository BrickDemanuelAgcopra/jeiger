#!/usr/bin/env bash
# One jeiger-ci instance, driven by ci-runner@<n>.service (TASK-148). Runs as
# the host's `runner` user (docker group). Installed to
# /usr/local/libexec/ci-runner/instance.sh by `ci-runner.sh host`.
#
#   instance.sh prepare <n>   the instance's own dockerd (ci-dind-<n>) is up,
#                             on the pinned image; recreated if the pin moved
#   instance.sh run <n>       one runner container, one job, then exit
#   instance.sh stop <n>      remove the runner container (dind stays: its
#                             image cache is the point of a persistent box)
#
# Both containers sit in ci-runner-<n>.slice, so the instance's memory cap
# covers the runner, its daemon and every container a job starts in it. The
# runner joins the daemon's network namespace, so a port a job's container
# publishes is on the runner's localhost — as on a hosted runner — and two
# instances' stacks (fixed container names, fixed ports) never meet. The daemon
# listens on a unix socket in a volume only these two containers mount; there
# is no TCP listener another instance could reach.
set -euo pipefail

readonly CONF=/etc/ci-runner/ci-runner.env
# shellcheck source=/dev/null
source "$CONF"

action="${1-}" n="${2-}"
[[ $n =~ ^[0-9]+$ ]] || {
  echo "usage: instance.sh prepare|run|stop <n>" >&2
  exit 2
}

readonly DIND="ci-dind-${n}" RUNNER="ci-runner-${n}" SLICE="ci-runner-${n}.slice"
readonly SOCK_VOL="ci-dind-${n}-sock" DATA_VOL="ci-dind-${n}-data"

case "$action" in
prepare)
  current="$(docker inspect --format '{{.Config.Image}}' "$DIND" 2>/dev/null || true)"
  if [[ -n $current && $current != "$DIND_IMAGE" ]]; then
    echo "${DIND}: image pin moved (${current} -> ${DIND_IMAGE}); recreating, cache volume kept"
    docker rm -f "$DIND" >/dev/null
    current=''
  fi
  if [[ -z $current ]]; then
    # `dockerd` as the first argument: the image's entrypoint then runs exactly
    # these flags instead of adding its defaults, one of which is a plain-TCP
    # listener on :2375. DOCKER_TLS_CERTDIR is empty so it generates no certs
    # for a TCP endpoint that does not exist.
    docker run -d --name "$DIND" --privileged \
      --cgroup-parent "$SLICE" \
      --network ci-net \
      --env DOCKER_TLS_CERTDIR= \
      --volume "${DATA_VOL}:/var/lib/docker" \
      --volume "${SOCK_VOL}:/var/run/dind" \
      --log-opt max-size=20m --log-opt max-file=3 \
      "$DIND_IMAGE" \
      dockerd --host=unix:///var/run/dind/docker.sock --group=2375 >/dev/null
  elif [[ $(docker inspect --format '{{.State.Running}}' "$DIND") != true ]]; then
    docker start "$DIND" >/dev/null
  fi
  ;;
run)
  docker rm -f "$RUNNER" >/dev/null 2>&1 || true
  exec docker run --rm --init --name "$RUNNER" \
    --cgroup-parent "$SLICE" \
    --network "container:${DIND}" \
    --volume "${SOCK_VOL}:/var/run/dind" \
    --volume "/srv/ci-runner/${n}:/config:ro" \
    --log-opt max-size=20m --log-opt max-file=3 \
    "$RUNNER_IMAGE"
  ;;
stop)
  docker rm -f "$RUNNER" >/dev/null 2>&1 || true
  ;;
*)
  echo "usage: instance.sh prepare|run|stop <n>" >&2
  exit 2
  ;;
esac
