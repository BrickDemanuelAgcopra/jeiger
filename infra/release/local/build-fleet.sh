#!/usr/bin/env bash
# Build every image in `images.json` at one tag and load it into the local k3s.
#
#   infra/release/local/build-fleet.sh v0.1.0
#   infra/release/local/build-fleet.sh v0.1.0 web-consumer api-worker   # a subset
#
# P41b · TASK-041b. The rehearsal's answer to the `images` job in `deploy.yml`:
# same Dockerfiles, same targets, same `NEXT_PUBLIC_*` build arguments derived
# from the chart by `web-build-args.sh` — and then `docker save | ctr import`
# instead of a registry push, because this cluster pulls nothing
# (`global.imagePullPolicy: Never`).
#
# It is deliberately NOT a second build matrix. `images.json` is the list and
# `web-build-args.sh` is the derivation; duplicating either here is how the
# rehearsal ends up building something the pipeline would not.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
readonly SCRIPT_DIR REPO_ROOT
readonly K3S_CONTAINER="${JEIGER_K3S_CONTAINER:-jeiger-k3s}"

TAG="${1-}"
[[ -n $TAG ]] || {
  printf 'usage: build-fleet.sh <tag> [image…]\n' >&2
  exit 2
}
shift || true
WANTED=("$@")

cd "$REPO_ROOT"

mapfile -t ALL < <(node -e '
  const images = require("./infra/docker/images.json");
  for (const i of images) if (i.buildable) console.log([i.name, i.dockerfile, i.target].join("\t"));
')

for entry in "${ALL[@]}"; do
  IFS=$'\t' read -r name dockerfile target <<<"$entry"

  if ((${#WANTED[@]})) && ! printf '%s\n' "${WANTED[@]}" | grep -qx "$name"; then
    continue
  fi

  args=()

  # The two build arguments `images.json` states, and then — for a `kind: web`
  # image — the four the CHART derives. Reading them from `web-build-args.sh`
  # rather than from the values file is what makes the bundle and the ConfigMap
  # beside it agree; see that script's header and PRD §12 question 196.
  while IFS='=' read -r key value; do
    [[ -n $key ]] && args+=(--build-arg "${key}=${value}")
  done < <(node -e '
    const images = require("./infra/docker/images.json");
    const image = images.find((i) => i.name === process.argv[1]);
    for (const [k, v] of Object.entries(image.buildArgs ?? {})) console.log(`${k}=${v}`);
  ' "$name")

  if node -e '
    const images = require("./infra/docker/images.json");
    process.exit(images.find((i) => i.name === process.argv[1]).perEnvironment ? 0 : 1);
  ' "$name"; then
    while IFS= read -r line; do
      [[ -n $line ]] && args+=(--build-arg "$line")
    done < <("${SCRIPT_DIR}/../web-build-args.sh" staging "$name")
  fi

  printf '\n==> %s:%s (%s, target %s)\n' "$name" "$TAG" "$dockerfile" "$target"
  docker build -q -f "$dockerfile" --target "$target" "${args[@]}" \
    -t "jeiger/${name}:${TAG}" . >/dev/null

  printf '    importing into %s…\n' "$K3S_CONTAINER"
  docker save "jeiger/${name}:${TAG}" | docker exec -i "$K3S_CONTAINER" ctr -n k8s.io images import - >/dev/null
  printf '    ok\n'
done

printf '\nimages in containerd at %s:\n' "$TAG"
# An exact suffix, not `index()`: a substring match on ":v0.1.0" also lists
# every ":v0.1.0-rc.N" left over from an earlier rehearsal, which makes the
# summary claim images this run did not build.
docker exec "$K3S_CONTAINER" ctr -n k8s.io images ls 2>/dev/null |
  awk -v suffix=":${TAG}" 'substr($1, length($1) - length(suffix) + 1) == suffix { print "  " $1 }'
