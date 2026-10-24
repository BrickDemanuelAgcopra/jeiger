#!/usr/bin/env bash
# Inside the runner container (TASK-148). Two modes:
#
#   entrypoint.sh register <name> <url>   one-time registration; the token is
#                                         ACTIONS_RUNNER_INPUT_TOKEN, which the
#                                         runner reads and removes from its own
#                                         environment. Writes the credential
#                                         into /config (the host's
#                                         /srv/ci-runner/<n>, mounted rw only here).
#   entrypoint.sh                         run exactly one job and exit.
set -euo pipefail

readonly RUNNER_DIR=/home/runner/actions-runner
readonly CREDENTIAL_FILES=(.runner .credentials .credentials_rsaparams)

wait_for_docker() {
  local _
  for _ in $(seq 1 60); do
    docker info >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "the instance's docker daemon did not answer on ${DOCKER_HOST}" >&2
  exit 1
}

cd "$RUNNER_DIR"

if [[ ${1-} == register ]]; then
  name="$2" url="$3"
  [[ -n ${ACTIONS_RUNNER_INPUT_TOKEN-} ]] || {
    echo 'no registration token in ACTIONS_RUNNER_INPUT_TOKEN' >&2
    exit 1
  }
  ./config.sh --unattended --url "$url" --name "$name" --labels jeiger-ci \
    --work _work --disableupdate --replace
  umask 077
  for f in "${CREDENTIAL_FILES[@]}"; do
    cp "$f" "/config/$f"
    chmod 0600 "/config/$f"
  done
  exit 0
fi

for f in "${CREDENTIAL_FILES[@]}"; do
  [[ -f /config/$f ]] || {
    echo "not registered: /config/$f is missing (ci-runner.sh register)" >&2
    exit 1
  }
  install -m 0600 "/config/$f" "$RUNNER_DIR/$f"
done

# _work and /tmp are host directories shared with the instance's daemon at the
# same paths (instance.sh), so they outlive the container: empty them before the
# listener can take a job. sudo, because containers the previous job started in
# that daemon wrote root-owned files there. The job-started hook cleans the
# other half of the state, the daemon itself. _work/.pnpm-store stays: it is
# pnpm's store, kept on _work's filesystem so installs hard-link (Dockerfile).
# So does _work/.turbo-cache, turbo's local cache (TASK-148b).
sudo find "$RUNNER_DIR/_work" -mindepth 1 -maxdepth 1 ! -name .pnpm-store ! -name .turbo-cache -exec rm -rf {} +
sudo find /tmp -mindepth 1 -delete
wait_for_docker

exec ./run.sh --once
