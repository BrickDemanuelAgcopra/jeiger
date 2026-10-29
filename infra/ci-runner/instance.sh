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
# The runner's own cache — Node, Playwright's browsers — is the volume
# ci-cache-<n>, mounted in the runner container only: it is what a job
# downloads, never what it builds, and no container the job starts sees it.
# pnpm's store is _work/.pnpm-store instead, on the same host directory as the
# checkout, because pnpm hard-links only within one filesystem (Dockerfile);
# turbo's cache is _work/.turbo-cache beside it (TASK-148b).
#
# Both containers sit in ci-runner-<n>.slice, so the instance's memory cap
# covers the runner, its daemon and every container a job starts in it. The
# runner joins the daemon's network namespace, so a port a job's container
# publishes is on the runner's localhost — as on a hosted runner — and two
# instances' stacks (fixed container names, fixed ports) never meet. The daemon
# listens on a unix socket in a volume only these two containers mount; there
# is no TCP listener another instance could reach.
#
# The job's checkout (_work) and /tmp are host directories mounted at the SAME
# paths in both containers. A job hands its daemon host paths — compose's
# `./postgres/entrypoint.sh:…`, a test's `docker run -v $(mktemp -d):/work` —
# and the daemon resolves them in its own filesystem. Without the shared paths
# they did not exist there, Docker mounted empty directories in their place,
# and Postgres came up unhealthy and promtool found no rules (first runs here).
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
readonly WORK_DIR="/srv/ci-work/${n}/work" TMP_DIR="/srv/ci-work/${n}/tmp"
readonly JOB_WORK=/home/runner/actions-runner/_work
# Bumped whenever the daemon's mounts or flags change, so `prepare` recreates
# it (3: --registry-mirror, TASK-166). A daemon falls back to Docker Hub itself
# when the mirror does not answer.
readonly DIND_LAYOUT=3

case "$action" in
prepare)
  current="$(docker inspect --format '{{.Config.Image}}' "$DIND" 2>/dev/null || true)"
  if [[ -n $current && $current != "$DIND_IMAGE" ]]; then
    echo "${DIND}: image pin moved (${current} -> ${DIND_IMAGE}); recreating, cache volume kept"
    docker rm -f "$DIND" >/dev/null
    current=''
  elif [[ -n $current &&
    $(docker inspect --format '{{index .Config.Labels "ci.jeiger.layout"}}' "$DIND") != "$DIND_LAYOUT" ]]; then
    echo "${DIND}: mounts changed (layout ${DIND_LAYOUT}); recreating, cache volume kept"
    docker rm -f "$DIND" >/dev/null
    current=''
  fi
  if [[ -z $current ]]; then
    # `dockerd` as the first argument: the image's entrypoint then runs exactly
    # these flags instead of adding its defaults, one of which is a plain-TCP
    # listener on :2375. DOCKER_TLS_CERTDIR is empty so it generates no certs
    # for a TCP endpoint that does not exist.
    docker run -d --name "$DIND" --privileged \
      --label "ci.jeiger.layout=${DIND_LAYOUT}" \
      --cgroup-parent "$SLICE" \
      --network ci-net \
      --env DOCKER_TLS_CERTDIR= \
      --volume "${DATA_VOL}:/var/lib/docker" \
      --volume "${SOCK_VOL}:/var/run/dind" \
      --volume "${WORK_DIR}:${JOB_WORK}" \
      --volume "${TMP_DIR}:/tmp" \
      --log-opt max-size=20m --log-opt max-file=3 \
      "$DIND_IMAGE" \
      dockerd --host=unix:///var/run/dind/docker.sock --group=2375 \
      --registry-mirror=http://ci-registry-mirror:5000 >/dev/null
  elif [[ $(docker inspect --format '{{.State.Running}}' "$DIND") != true ]]; then
    docker start "$DIND" >/dev/null
  fi
  ;;
run)
  # A fresh name per job, found again by its label. The previous job's
  # container is `--rm`, and Docker deletes its writable layer (the job's whole
  # _work: checkout, node_modules, builds) after the CLI has returned — minutes,
  # after a heavy job. Reusing one name made every start wait on that deletion
  # ("Conflict. The container name is already in use"), and systemd restarted
  # into the same wait. Now the deletion runs on while the next job starts.
  exec docker run --rm --init --name "${RUNNER}-$(date +%s)" \
    --label "ci.jeiger.instance=${n}" \
    --cgroup-parent "$SLICE" \
    --network "container:${DIND}" \
    --volume "${SOCK_VOL}:/var/run/dind" \
    --volume "${WORK_DIR}:${JOB_WORK}" \
    --volume "${TMP_DIR}:/tmp" \
    --volume "ci-cache-${n}:/home/runner/ci-cache" \
    --volume "/srv/ci-runner/${n}:/config:ro" \
    --log-opt max-size=20m --log-opt max-file=3 \
    "$RUNNER_IMAGE"
  ;;
stop)
  # SIGTERM, with time to close its session: a runner killed outright leaves its
  # session open on GitHub, and the next container is refused ("A session for
  # this runner already exists") until that session times out. `--rm` removes
  # the container after it stops.
  ids="$(docker ps -q --filter "label=ci.jeiger.instance=${n}")"
  [[ -z $ids ]] || docker stop --time 50 $ids >/dev/null 2>&1 || true
  ;;
*)
  echo "usage: instance.sh prepare|run|stop <n>" >&2
  exit 2
  ;;
esac
