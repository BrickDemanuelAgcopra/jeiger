#!/usr/bin/env bash
# ACTIONS_RUNNER_HOOK_JOB_STARTED (TASK-148): every job starts against an empty
# Docker daemon. The previous job's containers, volumes and networks are
# removed. Images and build cache are kept — they are the cache that makes this
# box faster than a hosted runner — until they pass a size cap, and then all of
# them go. A size cap, not an age filter: `docker image prune --filter until=`
# goes by when an image was created, so it would remove postgres or cassandra
# on every job and pull them again.
#
# The runner's own cache (ci-cache: Node, Playwright's browsers), pnpm's store
# (_work/.pnpm-store, on _work's filesystem so installs hard-link) and turbo's
# cache (_work/.turbo-cache, TASK-148b) are kept too, each under its own cap:
# every lockfile change adds to the store, every Playwright bump adds a browser
# and every new input adds turbo entries. turbo evicts its own past
# TURBO_CACHE_MAX_SIZE; the cap here is for when it does not.
#
# The rest of _work is not touched here: by the time this hook runs, the runner
# has already downloaded this job's actions into _work/_actions. It is empty
# anyway — the container is new for every job and entrypoint.sh removes all but
# the store before the listener starts.
set -euo pipefail

readonly IMAGE_CAP_BYTES=$((50 * 1024 ** 3))
readonly BUILD_CACHE_CAP_BYTES=$((20 * 1024 ** 3))
readonly RUNNER_CACHE=/home/runner/ci-cache RUNNER_CACHE_CAP_KIB=$((15 * 1024 ** 2))
# npm_config_store_dir is set in the image (Dockerfile). Turbo's directory is
# ci.yml's TURBO_CACHE_DIR on a pull request, which this hook does not see.
readonly PNPM_STORE="${npm_config_store_dir:?}" PNPM_STORE_CAP_KIB=$((15 * 1024 ** 2))
readonly TURBO_CACHE=/home/runner/actions-runner/_work/.turbo-cache TURBO_CACHE_CAP_KIB=$((15 * 1024 ** 2))

# Where the store lived before it moved to _work: nothing reads it any more.
rm -rf "$RUNNER_CACHE/pnpm-store"

cache_kib="$(du -sk "$RUNNER_CACHE" | cut -f1)"
if ((cache_kib > RUNNER_CACHE_CAP_KIB)); then
  echo "jeiger-ci: runner cache at ${cache_kib} KiB, over the cap: emptying it"
  find "$RUNNER_CACHE" -mindepth 1 -delete
fi

# Absent until the first install after a wipe; du fails, the cap check sees 0.
store_kib="$( (du -sk "$PNPM_STORE" 2>/dev/null || true) | cut -f1)"
if ((${store_kib:-0} > PNPM_STORE_CAP_KIB)); then
  echo "jeiger-ci: pnpm store at ${store_kib} KiB, over the cap: emptying it"
  rm -rf "$PNPM_STORE"
fi

# As the store: absent until the first turbo run on this instance.
turbo_kib="$( (du -sk "$TURBO_CACHE" 2>/dev/null || true) | cut -f1)"
if ((${turbo_kib:-0} > TURBO_CACHE_CAP_KIB)); then
  echo "jeiger-ci: turbo cache at ${turbo_kib} KiB, over the cap: emptying it"
  rm -rf "$TURBO_CACHE"
fi

echo "jeiger-ci: cleaning this instance's docker daemon"
ids="$(docker ps -aq)"
[[ -z $ids ]] || docker rm -f $ids >/dev/null
docker volume prune -af >/dev/null
docker network prune -f >/dev/null

df_json="$(curl -fsS --unix-socket "${DOCKER_HOST#unix://}" http://docker/system/df)"
layers="$(jq -r '.LayersSize // 0' <<<"$df_json")"
build_cache="$(jq -r '.BuilderSize // ([.BuildCache[]?.Size] | add) // 0' <<<"$df_json")"
if ((layers > IMAGE_CAP_BYTES)); then
  echo "jeiger-ci: images at ${layers} bytes, over the cap: removing all"
  docker image prune -af >/dev/null
fi
if ((build_cache > BUILD_CACHE_CAP_BYTES)); then
  echo "jeiger-ci: build cache at ${build_cache} bytes, over the cap: removing all"
  docker builder prune -af >/dev/null
fi
docker system df
